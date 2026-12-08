/* global Chart */
'use strict';

const cfg = window.APP_CONFIG;
const $ = (id) => document.getElementById(id);
const qsa = (sel, root = document) => [...root.querySelectorAll(sel)];
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const charts = {};
let currentCode = null;

/* =====================================================================
 * Token storage — session only, or "keep me signed in" (localStorage).
 * ===================================================================== */
const tokens = {
  get() {
    for (const s of [sessionStorage, localStorage]) {
      try { const t = JSON.parse(s.getItem('tokens') || 'null'); if (t) return t; } catch { /* storage blocked */ }
    }
    return null;
  },
  set(t) {
    try { (t.remember ? localStorage : sessionStorage).setItem('tokens', JSON.stringify(t)); } catch { /* ignore */ }
  },
  clear() {
    try { sessionStorage.removeItem('tokens'); localStorage.removeItem('tokens'); } catch { /* ignore */ }
  },
};

/* =====================================================================
 * Cognito user pool API, called directly over HTTPS (no SDK needed).
 * ===================================================================== */
class AuthError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const FRIENDLY = {
  UsernameExistsException: 'An account with this email already exists. Try signing in instead.',
  InvalidPasswordException: "That password doesn't meet the requirements below.",
  CodeMismatchException: "That code isn't right. Check the email and try again.",
  ExpiredCodeException: 'This code has expired. Request a new one.',
  UserNotFoundException: 'Incorrect email or password.',
  LimitExceededException: 'Too many attempts. Please wait a few minutes and try again.',
  TooManyRequestsException: 'Too many attempts. Please wait a few minutes and try again.',
  TooManyFailedAttemptsException: 'Too many attempts. Please wait a few minutes and try again.',
  UserNotConfirmedException: 'Please verify your email first.',
};

function friendly(code, message = '') {
  if (code === 'NotAuthorizedException') {
    if (/attempts exceeded/i.test(message)) return FRIENDLY.LimitExceededException;
    if (/disabled/i.test(message)) return 'This account has been disabled.';
    if (/refresh token/i.test(message)) return 'Your session has expired. Please sign in again.';
    return 'Incorrect email or password.';
  }
  if (code === 'InvalidParameterException' && /email|username/i.test(message)) return 'Please enter a valid email address.';
  return FRIENDLY[code] || message || 'Something went wrong. Please try again.';
}

async function cognito(action, body) {
  let r;
  try {
    r = await fetch(`https://cognito-idp.${cfg.region}.amazonaws.com/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': `AWSCognitoIdentityProviderService.${action}`,
      },
      body: JSON.stringify({ ClientId: cfg.clientId, ...body }),
    });
  } catch {
    throw new AuthError('Network', 'Network error. Check your connection and try again.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = String(data.__type || '').split('#').pop();
    throw new AuthError(code, friendly(code, data.message));
  }
  return data;
}

function saveAuth(result, remember, previous = {}) {
  tokens.set({
    access_token: result.AccessToken,
    id_token: result.IdToken,
    refresh_token: result.RefreshToken || previous.refresh_token,
    expires_at: Date.now() + (result.ExpiresIn - 60) * 1000,
    remember,
  });
}

async function signIn(email, password, remember) {
  const r = await cognito('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: email, PASSWORD: password },
  });
  if (r.ChallengeName) {
    throw new AuthError('Challenge', 'This account needs an extra sign-in step (e.g. MFA) that this app does not support yet.');
  }
  saveAuth(r.AuthenticationResult, remember);
}

async function accessToken() {
  const t = tokens.get();
  if (!t) return null;
  if (Date.now() < t.expires_at) return t.access_token;
  if (!t.refresh_token) { tokens.clear(); return null; }
  try {
    const r = await cognito('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: t.refresh_token } });
    saveAuth(r.AuthenticationResult, t.remember, t);
    return tokens.get().access_token;
  } catch {
    tokens.clear();
    return null;
  }
}

function idClaims() {
  const t = tokens.get();
  if (!t?.id_token) return {};
  try { return JSON.parse(decodeURIComponent(escape(atob(t.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))))); } catch { return {}; }
}

async function logout() {
  live.stop();
  const t = tokens.get();
  tokens.clear();
  if (t?.refresh_token) cognito('RevokeToken', { Token: t.refresh_token }).catch(() => {});
  history.pushState(null, '', '/');
  route();
}

/* =====================================================================
 * Small UI helpers: toasts, button loading, count-up, scroll reveal.
 * ===================================================================== */
function toast(text, kind = '') {
  const t = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: text });
  const box = $('toasts');
  while (box.children.length >= 2) box.firstElementChild.remove(); // show at most two at once
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 350); }, 2800);
}

async function withLoading(btn, fn) {
  btn.classList.add('loading'); btn.disabled = true;
  try { return await fn(); } finally { btn.classList.remove('loading'); btn.disabled = false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function replay(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth; // restart the CSS animation
  el.classList.add(cls);
}

function countUp(el, to, suffix = '') {
  if (REDUCED || to < 10) { el.textContent = to.toLocaleString() + suffix; return; }
  const start = performance.now(); const dur = 900;
  const step = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - (1 - p) ** 3;
    el.textContent = Math.round(to * eased).toLocaleString() + (p === 1 ? suffix : '');
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const revealer = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); revealer.unobserve(e.target); }
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' })
  : null;

function observeReveals(root = document, reset = false) {
  for (const el of qsa('.reveal', root)) {
    if (reset) el.classList.remove('in');
    if (revealer) revealer.observe(el); else el.classList.add('in');
  }
}

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  for (const c of children) e.append(c);
  return e;
}

/* =====================================================================
 * Views & routing: landing ↔ auth ↔ dashboard, with transitions.
 * ===================================================================== */
const VIEWS = ['welcome', 'auth', 'app'];
let currentView = null;

function show(view) {
  const signedIn = Boolean(tokens.get());
  $('login-btn').hidden = signedIn || view === 'auth';
  $('signup-btn').hidden = signedIn || view === 'auth';
  $('logout-btn').hidden = !signedIn;
  $('user-email').textContent = signedIn ? (idClaims().email || '') : '';
  if (view === currentView) return;
  for (const v of VIEWS) $(v).hidden = v !== view;
  const node = $(view);
  replay(node, 'entering');
  node.addEventListener('animationend', () => node.classList.remove('entering'), { once: true });
  window.scrollTo({ top: 0, behavior: currentView ? 'instant' : 'auto' });
  currentView = view;
  if (view === 'welcome') startTyping(); else stopTyping();
}

async function route() {
  const hash = location.hash.slice(1);
  const signedIn = Boolean(await accessToken().catch(() => null));
  if (signedIn) {
    if (hash) history.replaceState(null, '', '/');
    return enterApp();
  }
  if (['signin', 'signup', 'forgot'].includes(hash)) {
    show('auth');
    setMode(hash);
  } else {
    show('welcome');
  }
}

function openAuth(mode) {
  if (location.hash.slice(1) === mode) route(); else location.hash = mode;
}

/* =====================================================================
 * Auth screens
 * ===================================================================== */
const MODES = {
  signin: ['Welcome back', 'Sign in to manage your links and see their analytics.'],
  signup: ['Create your account', 'It takes less than a minute: just an email and a password.'],
  verify: ['Check your inbox', 'Enter the 6-digit code we emailed you to activate your account.'],
  forgot: ['Forgot your password?', "No problem. Enter your email and we'll send you a reset code."],
  reset: ['Choose a new password', 'Enter the code from your email and pick a new password.'],
};
const pending = { email: '', password: '', remember: true }; // in memory only, never stored
let mode = null;
let resendTimer = null;

function setMode(next) {
  const [title, sub] = MODES[next];
  const titleEl = $('auth-title');
  // keep the last word and the accent dot together so the dot never wraps alone
  const words = title.split(' ');
  const last = words.pop();
  const tail = el('span', { className: 'nowrap', textContent: /[?!]$/.test(last) ? last : '' });
  if (!tail.textContent) tail.append(last, el('span', { className: 'dot', textContent: '.' }));
  titleEl.replaceChildren(words.length ? words.join(' ') + ' ' : '', tail);
  $('auth-sub').textContent = sub;
  if (mode !== next) replay(titleEl, 'swap');

  const tabs = $('auth-tabs');
  tabs.classList.toggle('hidden-tabs', !['signin', 'signup'].includes(next));
  for (const b of qsa('[role=tab]', tabs)) b.setAttribute('aria-selected', String(b.dataset.mode === next));
  moveInk();

  for (const f of qsa('.auth-form')) {
    const on = f.dataset.mode === next;
    f.hidden = !on;
    if (on && mode !== next) replay(f, 'entering');
    if (on) f.querySelector('.form-error').textContent = '';
  }
  mode = next;

  // carry the email between screens
  const email = pending.email || $('si-email').value || $('su-email').value;
  if (next === 'signin' && email && !$('si-email').value) $('si-email').value = email;
  if (next === 'forgot' && email) $('fp-email').value = email;
  if (next === 'verify') {
    $('verify-email').textContent = pending.email;
    startResendCooldown();
    const env = $('envelope');
    env.classList.remove('idle', 'done', 'resend');
    $('f-verify').querySelector('.code').classList.remove('checking', 'success', 'error');
    replay(env, 'play');
  }
  if (next === 'reset') $('reset-email').textContent = pending.email;

  const first = qsa(`.auth-form[data-mode="${next}"] input`).find((i) => !i.value && i.type !== 'checkbox');
  setTimeout(() => first?.focus({ preventScroll: true }), REDUCED ? 0 : 250);
}

function moveInk() {
  const sel = qsa('#auth-tabs [role=tab]').find((b) => b.getAttribute('aria-selected') === 'true');
  const ink = document.querySelector('.tab-ink');
  if (!sel || !ink) return;
  // transform only (no layout animation): the ink is 100px wide and scaled to the tab
  ink.style.transform = `translateX(${sel.offsetLeft}px) scaleX(${sel.offsetWidth / 100})`;
}

function formError(form, msg) {
  form.querySelector('.form-error').textContent = msg;
  if (msg) replay(form, 'shake');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function checkEmail(input) {
  const ok = EMAIL_RE.test(input.value.trim());
  input.closest('.field').classList.toggle('invalid', !ok);
  return ok;
}

function passwordRules(pw) {
  return { len: pw.length >= 10, upper: /[A-Z]/.test(pw), lower: /[a-z]/.test(pw), num: /\d/.test(pw) };
}

function bindPasswordMeter(inputId) {
  const input = $(inputId);
  const form = input.closest('form');
  const bar = form.querySelector('.strength span');
  const items = qsa(`.rules[data-for="${inputId}"] li`);
  input.addEventListener('input', () => {
    const r = passwordRules(input.value);
    const score = Object.values(r).filter(Boolean).length + (input.value.length >= 14 ? 1 : 0);
    for (const li of items) li.classList.toggle('ok', r[li.dataset.rule]);
    bar.style.transform = `scaleX(${Math.min(1, score / 5)})`;
    bar.style.background = ['var(--danger)', 'var(--danger)', 'var(--warn)', 'var(--warn)', 'var(--accent)', 'var(--ok)'][score];
  });
}

function passwordOk(inputId) {
  return Object.values(passwordRules($(inputId).value)).every(Boolean);
}

function buildCode(container) {
  container.replaceChildren();
  const boxes = Array.from({ length: 6 }, (_, i) => el('input', {
    inputMode: 'numeric', autocomplete: i === 0 ? 'one-time-code' : 'off', maxLength: 1, ariaLabel: `Digit ${i + 1}`,
  }));
  boxes.forEach((b, i) => b.style.setProperty('--i', i)); // stagger index for CSS animations
  boxes.forEach((b, i) => {
    b.addEventListener('input', () => {
      b.value = b.value.replace(/\D/g, '').slice(-1);
      b.classList.toggle('filled', Boolean(b.value));
      container.classList.remove('error');
      const err = container.closest('form').querySelector('.form-error');
      if (err) err.textContent = '';
      if (b.value) replay(b, 'pop-digit');
      if (b.value && boxes[i + 1]) boxes[i + 1].focus();
      if (boxes.every((x) => x.value)) container.closest('form').requestSubmit();
    });
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !b.value && boxes[i - 1]) { boxes[i - 1].focus(); boxes[i - 1].value = ''; boxes[i - 1].classList.remove('filled'); }
      if (e.key === 'ArrowLeft' && boxes[i - 1]) boxes[i - 1].focus();
      if (e.key === 'ArrowRight' && boxes[i + 1]) boxes[i + 1].focus();
    });
    b.addEventListener('paste', (e) => {
      const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
      if (!digits) return;
      e.preventDefault();
      boxes.forEach((x, k) => { x.value = digits[k] || ''; x.classList.toggle('filled', Boolean(x.value)); });
      (boxes[digits.length] || boxes[5]).focus();
      if (digits.length === 6) container.closest('form').requestSubmit();
    });
  });
  container.append(...boxes);
}
const codeValue = (name) => qsa(`[data-code="${name}"] input`).map((i) => i.value).join('');
const clearCode = (name) => { for (const i of qsa(`[data-code="${name}"] input`)) { i.value = ''; i.classList.remove('filled'); } };

function startResendCooldown(seconds = 30) {
  const btn = $('resend');
  clearInterval(resendTimer);
  let left = seconds;
  btn.disabled = true;
  btn.textContent = `Resend in ${left}s`;
  resendTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) { clearInterval(resendTimer); btn.disabled = false; btn.textContent = 'Resend code'; return; }
    btn.textContent = `Resend in ${left}s`;
  }, 1000);
}

async function afterSignIn(message) {
  pending.password = '';
  history.replaceState(null, '', '/');
  await enterApp();
  toast(message, 'ok');
}

function wireAuth() {
  // Sign in
  $('f-signin').addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const email = $('si-email').value.trim().toLowerCase();
    const password = $('si-pass').value;
    if (!checkEmail($('si-email'))) return formError(form, 'Please enter a valid email address.');
    if (!password) return formError(form, 'Please enter your password.');
    formError(form, '');
    withLoading(form.querySelector('[type=submit]'), async () => {
      try {
        await signIn(email, password, $('si-remember').checked);
        const name = idClaims().name;
        await afterSignIn(name ? `Welcome back, ${name.split(' ')[0]}!` : 'Welcome back!');
      } catch (err) {
        if (err.code === 'UserNotConfirmedException') {
          Object.assign(pending, { email, password, remember: $('si-remember').checked });
          await cognito('ResendConfirmationCode', { Username: email }).catch(() => {});
          setMode('verify');
          toast('Verify your email first, we sent you a new code');
          return;
        }
        formError(form, err.message);
      }
    });
  });

  // Sign up
  $('f-signup').addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const email = $('su-email').value.trim().toLowerCase();
    const password = $('su-pass').value;
    const name = $('su-name').value.trim();
    if (!checkEmail($('su-email'))) return formError(form, 'Please enter a valid email address.');
    if (!passwordOk('su-pass')) return formError(form, 'Your password needs to meet all four requirements.');
    formError(form, '');
    withLoading(form.querySelector('[type=submit]'), async () => {
      try {
        const attrs = [{ Name: 'email', Value: email }];
        if (name) attrs.push({ Name: 'name', Value: name });
        await cognito('SignUp', { Username: email, Password: password, UserAttributes: attrs });
        Object.assign(pending, { email, password, remember: true });
        clearCode('verify');
        setMode('verify');
      } catch (err) {
        formError(form, err.message);
      }
    });
  });

  // Verify email
  $('f-verify').addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const code = codeValue('verify');
    if (code.length !== 6) return formError(form, 'Enter all 6 digits.');
    const boxes = form.querySelector('.code');
    const env = $('envelope');
    boxes.classList.remove('error', 'success');
    boxes.classList.add('checking');
    withLoading(form.querySelector('[type=submit]'), async () => {
      try {
        await cognito('ConfirmSignUp', { Username: pending.email, ConfirmationCode: code });
        // success: green wave across the boxes and a check on the envelope, then continue
        boxes.classList.replace('checking', 'success');
        env.classList.remove('play', 'resend');
        env.classList.add('idle', 'done');
        await sleep(1100);
        if (pending.password) {
          await signIn(pending.email, pending.password, pending.remember);
          await afterSignIn('Your account is ready. Welcome to MicroURL!');
        } else {
          location.hash = 'signin';
          toast('Email verified. You can sign in now', 'ok');
        }
      } catch (err) {
        boxes.classList.remove('checking');
        replay(boxes, 'error'); // boxes turn red and shake
        form.querySelector('.form-error').textContent = err.message;
        setTimeout(() => {
          clearCode('verify');
          boxes.classList.remove('error');
          qsa('[data-code="verify"] input')[0].focus();
        }, 700);
      }
    });
  });

  $('resend').addEventListener('click', async () => {
    try {
      await cognito('ResendConfirmationCode', { Username: pending.email });
      const env = $('envelope');
      env.classList.remove('play', 'done');
      env.classList.add('idle');
      replay(env, 'resend'); // the envelope flies off and a fresh one comes back
      toast('New code sent', 'ok');
      startResendCooldown();
    } catch (err) { formError($('f-verify'), err.message); }
  });

  // Forgot password
  $('f-forgot').addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const email = $('fp-email').value.trim().toLowerCase();
    if (!checkEmail($('fp-email'))) return formError(form, 'Please enter a valid email address.');
    withLoading(form.querySelector('[type=submit]'), async () => {
      try {
        await cognito('ForgotPassword', { Username: email });
        pending.email = email;
        clearCode('reset');
        setMode('reset');
        toast('If that account exists, a reset code is on its way');
      } catch (err) { formError(form, err.message); }
    });
  });

  // Reset password
  $('f-reset').addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const code = codeValue('reset');
    if (code.length !== 6) return formError(form, 'Enter the 6-digit code from your email.');
    if (!passwordOk('rp-pass')) return formError(form, 'Your new password needs to meet all four requirements.');
    withLoading(form.querySelector('[type=submit]'), async () => {
      try {
        await cognito('ConfirmForgotPassword', { Username: pending.email, ConfirmationCode: code, Password: $('rp-pass').value });
        await signIn(pending.email, $('rp-pass').value, true);
        await afterSignIn('Password updated. You are signed in');
      } catch (err) { formError(form, err.message); }
    });
  });

  // Tabs, mode links, show/hide password, live validation
  for (const b of qsa('#auth-tabs [role=tab]')) b.addEventListener('click', () => { location.hash = b.dataset.mode; });
  for (const b of qsa('[data-mode-go]')) {
    b.addEventListener('click', () => {
      const m = b.dataset.modeGo;
      if (['signin', 'signup', 'forgot'].includes(m)) location.hash = m; else setMode(m);
    });
  }
  for (const b of qsa('[data-eye]')) {
    b.addEventListener('click', () => {
      const input = $(b.dataset.eye);
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      b.classList.toggle('on', !showing);
      b.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      input.focus();
    });
  }
  for (const id of ['si-email', 'su-email', 'fp-email']) {
    $(id).addEventListener('blur', () => { if ($(id).value) checkEmail($(id)); });
    $(id).addEventListener('input', () => $(id).closest('.field').classList.remove('invalid'));
  }
  bindPasswordMeter('su-pass');
  bindPasswordMeter('rp-pass');
  buildCode(document.querySelector('[data-code="verify"]'));
  buildCode(document.querySelector('[data-code="reset"]'));
  $('auth-back').addEventListener('click', () => { history.pushState(null, '', '/'); route(); });
  window.addEventListener('resize', moveInk);
}

/* =====================================================================
 * Management API
 * ===================================================================== */
async function api(path, opts = {}) {
  const token = await accessToken();
  if (!token) { sessionExpired(); throw new Error('Not signed in'); }
  const r = await fetch(`${cfg.apiBase}${path}`, {
    ...opts,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  if (r.status === 401) { sessionExpired(); throw new Error('Session expired'); }
  if (r.status === 204) return null;
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = body.error || `Request failed (${r.status})`;
    throw new Error(r.status === 429 ? `${msg} (try again in ${r.headers.get('retry-after') || 60}s)` : msg);
  }
  return body;
}

function sessionExpired() {
  tokens.clear();
  toast('Your session expired. Please sign in again', 'err');
  openAuth('signin');
}

/* =====================================================================
 * Dashboard
 * ===================================================================== */
async function enterApp() {
  show('app');
  const name = idClaims().name;
  $('greeting').textContent = name ? `Hi, ${name.split(' ')[0]}` : 'Dashboard';
  observeReveals($('app'));
  await loadLinks({ skeleton: true }).catch((err) => setMsg(err.message, 'err'));
  live.start();
}

function setMsg(text, kind = '') {
  const m = $('create-msg');
  m.textContent = text;
  m.className = `msg ${kind}`;
}

function skeleton() {
  $('links').replaceChildren(...Array.from({ length: 3 }, () => el('tr', { className: 'skeleton' },
    ...[90, 260, 40, 70, 120].map((w) => el('td', {}, el('div', { className: 'bar', style: `width:${w}px;max-width:100%` }))))));
}

async function copyLink(url, btn) {
  try {
    await navigator.clipboard.writeText(url);
    if (btn) { btn.textContent = 'Copied ✓'; replay(btn, 'flash'); setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('flash'); }, 1400); }
    toast('Link copied to clipboard', 'ok');
  } catch {
    toast('Could not copy. Select the link and copy it manually', 'err');
  }
}

function linkRow(l, i, highlight) {
  const tr = el('tr', { className: l.code === highlight ? 'new' : '', style: `--i:${i}` });
  tr.dataset.code = l.code;
  const actions = el('td', { className: 'actions' });
  const renderActions = () => {
    const copy = el('button', { className: 'link-btn', textContent: 'Copy', onclick: () => copyLink(l.shortUrl, copy) });
    const qr = el('button', { className: 'link-btn', textContent: 'QR', onclick: () => openQr(l.shortUrl, l.code) });
    const stats = el('button', { className: 'link-btn', textContent: 'Stats', onclick: () => showStats(l.code) });
    const del = el('button', { className: 'link-btn danger', textContent: 'Delete', onclick: askDelete });
    actions.replaceChildren(copy, qr, stats, del);
  };
  const askDelete = () => {
    const yes = el('button', { className: 'link-btn danger', textContent: 'Yes, delete', onclick: doDelete });
    const no = el('button', { className: 'link-btn', textContent: 'Cancel', onclick: renderActions });
    actions.replaceChildren(el('span', { className: 'confirm', textContent: 'Delete this link?' }), yes, no);
  };
  const doDelete = async () => {
    try {
      await api(`/api/links/${encodeURIComponent(l.code)}`, { method: 'DELETE' });
      tr.classList.add('out');
      setTimeout(() => { tr.remove(); updateCount(); }, REDUCED ? 0 : 320);
      if (currentCode === l.code) $('stats').hidden = true;
    } catch (err) { toast(err.message, 'err'); renderActions(); }
  };
  renderActions();
  tr.append(
    el('td', {}, el('a', { href: l.shortUrl, target: '_blank', rel: 'noopener', textContent: `/r/${l.code}` })),
    el('td', { className: 'dest', title: l.url, textContent: l.title ? `${l.title}: ${l.url}` : l.url }),
    el('td', { className: 'num clicks' }, el('span', { className: 'count', textContent: l.clicks.toLocaleString() })),
    el('td', { textContent: new Date(l.createdAt).toLocaleDateString() }),
    actions,
  );
  return tr;
}

function updateCount() {
  const n = qsa('#links tr:not(.skeleton)').length;
  $('link-count').textContent = n ? `(${n})` : '';
  $('empty').hidden = n > 0;
  document.querySelector('.links thead').hidden = n === 0;
}

async function loadLinks({ skeleton: showSkeleton = false, highlight = null } = {}) {
  if (showSkeleton) { skeleton(); $('empty').hidden = true; }
  const { items } = await api('/api/links?limit=100');
  $('links').replaceChildren(...items.map((l, i) => linkRow(l, i, highlight)));
  updateCount();
}

/* ---------- QR codes (vendor/qrcode.js, drawn on a canvas, downloadable as PNG) ---------- */
function openQr(url, code) {
  const dlg = $('qr-dialog');
  const canvas = $('qr-canvas');
  const qr = qrcode(0, 'M'); // auto version, medium error correction
  qr.addData(url);
  qr.make();
  const quiet = 4; // quiet zone, in modules, required for reliable scanning
  const n = qr.getModuleCount();
  const scale = Math.max(4, Math.floor(480 / (n + quiet * 2)));
  const size = (n + quiet * 2) * scale;
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  const paper = css('--qr-paper'), ink = css('--qr-ink');
  // Draws every module on a diagonal up to `diag` (row + col), so the code sweeps in from the top-left.
  const drawUpTo = (diag) => {
    ctx.fillStyle = paper; ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = ink;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n && r + c <= diag; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
    }
  };
  const last = 2 * n - 2;
  cancelAnimationFrame(qrSweep);
  if (REDUCED) drawUpTo(last);
  else {
    drawUpTo(-1);
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 400);
      drawUpTo(Math.round(easeOut(t) * last));
      if (t < 1) qrSweep = requestAnimationFrame(step);
    };
    qrSweep = requestAnimationFrame(step);
  }
  $('qr-url').textContent = url.replace(/^https?:\/\//, '');
  $('qr-download').onclick = () => canvas.toBlob((blob) => {
    const a = el('a', { href: URL.createObjectURL(blob), download: `microurl-${code}.png` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');
  dlg.showModal();
  if (!REDUCED) {
    dlg.animate([{ opacity: 0, transform: 'translateY(8px) scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE_OUT });
    try { dlg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: EASE_OUT, pseudoElement: '::backdrop' }); } catch { /* older browsers */ }
  }
}

let qrSweep = 0;
let qrClosing = false;
function closeQr() {
  const dlg = $('qr-dialog');
  if (REDUCED || qrClosing) return dlg.close();
  qrClosing = true;
  dlg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: EASE_OUT }).onfinish = () => { qrClosing = false; dlg.close(); };
  try { dlg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: EASE_OUT, pseudoElement: '::backdrop' }); } catch { /* older browsers */ }
}
{
  const dlg = $('qr-dialog');
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeQr(); }); // Esc
  dlg.querySelector('button[value="close"]').addEventListener('click', (e) => { e.preventDefault(); closeQr(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeQr(); }); // backdrop click
}

/* ---------- Motion helpers for live updates (one curve: cubic-bezier(.16, 1, .3, 1)) ---------- */
const EASE_OUT = 'cubic-bezier(.16, 1, .3, 1)';
/** The same curve as a function of t, for canvas drawing. */
function easeOut(t) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    const x = 3 * (1 - m) ** 2 * m * 0.16 + 3 * (1 - m) * m * m * 0.3 + m ** 3;
    if (x < t) lo = m; else hi = m;
  }
  const m = (lo + hi) / 2;
  return 3 * (1 - m) ** 2 * m + 3 * (1 - m) * m * m + m ** 3;
}

const glyph = (c, cls) => el('span', { className: cls, textContent: c });
/** Odometer: sets el's text, rolling up only the characters that changed (rightmost first). */
function rollText(el, next) {
  let cells = [...el.querySelectorAll(':scope > .ch')];
  const prev = cells.length ? el.dataset.v : el.textContent;
  el.dataset.v = next;
  const build = (text) => {
    el.replaceChildren(...[...text].map((c) => { const ch = glyph('', 'ch'); ch.append(glyph(c, 'cur')); return ch; }));
    return [...el.children];
  };
  if (REDUCED || prev.length !== next.length) { build(next); return; }
  if (!cells.length) cells = build(prev); // first update: split the plain text into cells
  let rank = 0;
  for (let i = next.length - 1; i >= 0; i--) {
    if (prev[i] === next[i]) continue;
    const cell = cells[i];
    cell.querySelectorAll('.old').forEach((o) => o.remove());
    const out = cell.querySelector('.cur');
    out.className = 'old';
    const inn = glyph(next[i], 'cur');
    cell.append(inn);
    const delay = rank++ * 30;
    inn.animate([{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }], { duration: 320, delay, easing: EASE_OUT, fill: 'backwards' });
    out.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-100%)', opacity: 0 }], { duration: 320, delay, easing: EASE_OUT, fill: 'forwards' }).onfinish = () => out.remove();
  }
}

/** The arrival of new clicks on one row: a "+N" that rises and fades, a fading wash, one ring on the Live dot. */
function announceClicks(tr, added) {
  if (REDUCED) return;
  for (const td of tr.cells) {
    const wash = el('span', { className: 'row-wash' });
    td.append(wash);
    wash.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1200, easing: EASE_OUT }).onfinish = () => wash.remove();
  }
  const cell = tr.querySelector('.clicks');
  if (added > 0 && cell) {
    const plus = el('span', { className: 'plus', textContent: `+${added}`, ariaHidden: 'true' });
    cell.append(plus);
    plus.animate([
      { opacity: 0, transform: 'translateY(4px)' },
      { opacity: 1, transform: 'translateY(0)', offset: 0.2 },
      { opacity: 0, transform: 'translateY(-8px)' },
    ], { duration: 900, easing: EASE_OUT }).onfinish = () => plus.remove();
  }
  document.querySelector('#live-status .live-ring')
    ?.animate([{ transform: 'scale(1)', opacity: 0.5 }, { transform: 'scale(2.6)', opacity: 0 }], { duration: 900, easing: EASE_OUT });
}

/* ---------- Live click counter (API Gateway WebSocket) ---------- */
const live = (() => {
  let ws = null;
  let retry = 0;
  let timer = null;
  let wanted = false;

  const setState = (state) => {
    const s = $('live-status');
    s.dataset.state = state;
    s.querySelector('.live-label').textContent = { on: 'Live', connecting: 'Connecting', off: 'Offline' }[state];
  };

  async function connect() {
    const base = window.APP_CONFIG?.wsUrl;
    if (!wanted || !base) return;
    const token = await accessToken().catch(() => null);
    if (!token) return;
    setState('connecting');
    ws = new WebSocket(`${base}?token=${encodeURIComponent(token)}`);
    ws.onopen = () => { retry = 0; setState('on'); };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'clicks') for (const item of msg.items || []) applyClicks(item);
    };
    ws.onclose = () => {
      ws = null;
      if (!wanted) return setState('off');
      setState('connecting');
      const delay = Math.min(30000, 1000 * 2 ** retry++); // 1s, 2s, 4s ... 30s
      timer = setTimeout(connect, delay);
    };
  }

  return {
    start() { if (wanted) return; wanted = true; retry = 0; connect(); },
    stop() { wanted = false; clearTimeout(timer); ws?.close(); setState('off'); },
  };
})();

/** A live update for one link: { code, clicks, added, lastClickAt }. */
function applyClicks({ code, clicks, added }) {
  const tr = document.querySelector(`#links tr[data-code="${CSS.escape(code)}"]`);
  if (tr) {
    rollText(tr.querySelector('.clicks .count'), Number(clicks).toLocaleString());
    announceClicks(tr, added);
  }
  if (currentCode === code && !$('stats').hidden) {
    rollText($('k-total'), Number(clicks).toLocaleString());
    const w = $('k-window');
    const suffix = w.textContent.trim().endsWith('+') ? '+' : '';
    rollText(w, (Number(w.textContent.replace(/\D/g, '')) + added).toLocaleString() + suffix);
    const chart = charts['c-time'];
    if (chart) {
      const data = chart.data.datasets[0].data;
      data[data.length - 1] += added; // today's bucket
      chart.update();
    }
  }
}

/* ---------- Charts ---------- */
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const GREYS = ['#0a0a0a', '#5c5c5c', '#9a9a9a', '#c8c8c8', '#e2e2e2'];

function drawChart(id, type, labels, data, extra = {}) {
  charts[id]?.destroy();
  const accent = css('--accent') || '#2f6bff';
  const line = css('--line') || '#ececec';
  Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
  Chart.defaults.color = css('--muted') || '#6b6b6b';
  const dataset = type === 'line'
    ? { data, borderColor: accent, backgroundColor: `${accent}14`, fill: true, tension: 0.35, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 }
    : type === 'bar'
      ? { data, backgroundColor: data.map((_, i) => (i === 0 ? accent : '#bdbdbd')), borderRadius: 4, barThickness: 14 }
      : { data, backgroundColor: [accent, ...GREYS], borderWidth: 0 };
  charts[id] = new Chart($(id), {
    type,
    data: { labels, datasets: [dataset] },
    options: {
      animation: REDUCED ? false : { duration: 1000, easing: 'easeOutQuart', delay: (ctx) => (type === 'bar' ? ctx.dataIndex * 80 : 0) },
      maintainAspectRatio: type !== 'line',
      cutout: type === 'doughnut' ? '72%' : undefined,
      plugins: {
        legend: { display: type === 'doughnut', position: 'right', labels: { boxWidth: 8, boxHeight: 8, usePointStyle: true } },
        tooltip: { backgroundColor: '#0a0a0a', padding: 10, cornerRadius: 8, displayColors: false },
      },
      scales: type === 'doughnut' ? {} : {
        x: { grid: { display: false }, border: { color: line }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } },
        y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: line }, border: { display: false } },
      },
      ...extra,
    },
  });
}

async function showStats(code) {
  const fresh = currentCode !== code || $('stats').hidden;
  currentCode = code;
  $('stats').hidden = false;
  $('stats-code').textContent = `/r/${code}`;
  if (fresh) observeReveals($('stats'), true);
  try {
    const s = await api(`/api/links/${encodeURIComponent(code)}/stats?days=${$('stats-days').value}`);
    countUp($('k-total'), s.link.clicks);
    countUp($('k-window'), s.totalInWindow, s.truncated ? '+' : '');
    countUp($('k-unique'), s.uniqueVisitors);
    countUp($('k-bots'), s.botClicks);
    drawChart('c-time', 'line', s.timeseries.map((p) => p.date.slice(5)), s.timeseries.map((p) => p.count));
    drawChart('c-country', 'bar', s.countries.map((x) => x.key), s.countries.map((x) => x.count), { indexAxis: 'y' });
    drawChart('c-ref', 'bar', s.referrers.map((x) => x.key), s.referrers.map((x) => x.count), { indexAxis: 'y' });
    drawChart('c-device', 'doughnut', s.devices.map((x) => x.key), s.devices.map((x) => x.count));
    drawChart('c-browser', 'doughnut', s.browsers.map((x) => x.key), s.browsers.map((x) => x.count));
    if (fresh) $('stats').scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
  } catch (err) { toast(err.message, 'err'); }
}

async function onCreate(e) {
  e.preventDefault();
  const form = e.currentTarget;
  const urlField = $('url').closest('.url-field');
  const raw = $('url').value.trim();
  if (!raw) { urlField.classList.add('invalid'); setMsg('Paste a link to shorten.', 'err'); $('url').focus(); return; }
  urlField.classList.remove('invalid');
  setMsg('');
  await withLoading(form.querySelector('[type=submit]'), async () => {
    try {
      const body = { url: /^https?:\/\//i.test(raw) ? raw : `https://${raw}` };
      if ($('alias').value.trim()) body.alias = $('alias').value.trim();
      if ($('title').value.trim()) body.title = $('title').value.trim();
      if ($('expires').value) body.expiresAt = new Date(`${$('expires').value}T23:59:59`).toISOString();
      const link = await api('/api/links', { method: 'POST', body: JSON.stringify(body) });
      form.reset();
      const result = $('result');
      $('result-link').textContent = link.shortUrl.replace(/^https:\/\//, '');
      $('result-link').href = link.shortUrl;
      $('result-copy').onclick = () => copyLink(link.shortUrl, $('result-copy'));
      $('result-qr').onclick = () => openQr(link.shortUrl, link.code);
      result.hidden = true;
      void result.offsetWidth; // re-trigger the entrance animation
      result.hidden = false;
      await loadLinks({ highlight: link.code });
    } catch (err) {
      urlField.classList.add('invalid');
      setMsg(err.message, 'err');
    }
  });
}

/* =====================================================================
 * Landing page: typing demo + sticky nav
 * ===================================================================== */
let typingTimer = null;
function startTyping() {
  const target = $('typed');
  $('demo-host').textContent = location.host; // the real short-link format of this deployment
  const words = ['spring-sale', 'k8Xa2Pq', 'aws-docs', 'cv-2026'];
  if (REDUCED) { target.textContent = words[0]; return; }
  let w = 0; let i = 0; let deleting = false;
  stopTyping();
  const tick = () => {
    const word = words[w];
    i += deleting ? -1 : 1;
    target.textContent = word.slice(0, i);
    let delay = deleting ? 45 : 95;
    if (!deleting && i === word.length) { deleting = true; delay = 1600; }
    if (deleting && i === 0) { deleting = false; w = (w + 1) % words.length; delay = 400; }
    typingTimer = setTimeout(tick, delay);
  };
  typingTimer = setTimeout(tick, 1200);
}
function stopTyping() { clearTimeout(typingTimer); }

/* =====================================================================
 * Boot
 * ===================================================================== */
function init() {
  $('login-btn').onclick = () => openAuth('signin');
  $('signup-btn').onclick = () => openAuth('signup');
  $('logout-btn').onclick = logout;
  $('logo').addEventListener('click', (e) => { e.preventDefault(); history.pushState(null, '', '/'); route(); });
  for (const b of qsa('[data-auth]')) b.addEventListener('click', () => openAuth(b.dataset.auth));
  $('create-form').addEventListener('submit', onCreate);
  $('url').addEventListener('input', () => $('url').closest('.url-field').classList.remove('invalid'));
  $('refresh').onclick = async () => {
    $('refresh').classList.add('spinning');
    try { await loadLinks(); if (currentCode && !$('stats').hidden) await showStats(currentCode); } catch (err) { toast(err.message, 'err'); }
    setTimeout(() => $('refresh').classList.remove('spinning'), 400);
  };
  $('stats-days').onchange = () => currentCode && showStats(currentCode);
  wireAuth();
  observeReveals();
  const nav = $('nav');
  window.addEventListener('scroll', () => nav.classList.toggle('scrolled', window.scrollY > 8), { passive: true });
  window.addEventListener('hashchange', route);
  window.addEventListener('popstate', route);
  document.body.classList.remove('is-loading');
  route();
}
init();

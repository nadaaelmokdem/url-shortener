---
title: "MicroURL: A Serverless URL Shortener with Click Analytics on AWS"
subtitle: "Cloud Computing Project Report"
---

| | |
|------------------------|----------------------------------------------------------------------------|
| **Project title** | MicroURL: Serverless URL Shortener with Analytics, Click Tracking, Statistics Dashboard and Rate Limiting |
| **Course / module** | *[course code and name]* |
| **Team** | *[Name 1 (ID)]* · *[Name 2 (ID)]* · *[Name 3 (ID)]* · *[Name 4 (ID)]* |
| **Public URL** | https://d1bmjb321goiov.cloudfront.net |
| **Repository** | https://github.com/nadaaelmokdem/url-shortener |
| **Date** | *[submission date]* |

\newpage

# 1. Problem statement and target users

Long URLs with tracking parameters are hard to share in posts, slides, SMS and printed material. Their owners also have no idea what happens after they share them. Commercial shorteners such as Bitly put analytics behind paid tiers and keep the data on someone else's platform. The goal of this project is a self-hosted shortener that:

1. turns any http/https URL into a short link (`/r/abc1234`, or a custom alias such as `/r/spring-sale`) that redirects in tens of milliseconds;
2. records every click (time, country, referrer, device, browser, OS, unique visitors) without storing personal data such as raw IP addresses;
3. shows these statistics in a web dashboard to the link's owner only;
4. stays available and cheap whether it receives ten clicks a day or a viral spike of hundreds per second;
5. protects itself from abuse (link spam, click flooding, scraping) with rate limiting.

**Target users**

* *Marketing teams and small businesses* who need campaign links and want to compare channels (e.g. LinkedIn vs. newsletter referrers).
* *Lecturers, student societies and event organisers* who share links on slides and posters and want to know how many people used them.
* *Developers* who want a shortener with an API (JWT-authenticated REST) to integrate into their own tools.

Traffic for this kind of service is **spiky and read-heavy**. A link may get no clicks for days, then thousands within minutes of being posted. That pattern drives most of the design choices below.

# 2. Architecture

![Figure 1: Architecture. Front end, back end, managed services and network paths.](architecture.png){width=17cm}

## 2.1 Components

| Layer | AWS service | Role |
|------------------|--------------------------------------|--------------------------------------------|
| Network / edge | **Amazon CloudFront** | Single public HTTPS entry point. Routes `/` to S3 (cached), and `/api/*` and `/r/*` to API Gateway (never cached). Applies security headers and injects a secret origin header. |
| Edge security (optional) | **AWS WAF** | IP rate-based rule and AWS managed common rule set, attached to CloudFront. |
| Front end | **Amazon S3** | Hosts the static dashboard (HTML/JS/CSS). The bucket is private; only CloudFront can read it through Origin Access Control. |
| Identity | **Amazon Cognito** | User pool with email verification, password policy and optional TOTP MFA. Our own sign-up/sign-in screens call the Cognito API directly; Cognito issues the JWTs. |
| API | **Amazon API Gateway (HTTP API)** | Routes, JWT authorizer, stage and route throttling, access logs. |
| Compute | **AWS Lambda** (Node.js 22, arm64) | `api` (link management and statistics), `redirect` (hot path), `click-processor` (async analytics). |
| Messaging | **Amazon SQS** | Buffers click events between the redirect and the processor, with a dead-letter queue. |
| Database | **Amazon DynamoDB** (on-demand) | `links` (with `owner-index` GSI), `clicks` (time-ordered per link, 90-day TTL), `ratelimit` (atomic counters with TTL). |
| Keys | **AWS KMS** | Customer-managed key with yearly rotation. Encrypts DynamoDB, Lambda environment variables and SNS. |
| Observability | **Amazon CloudWatch**, **AWS X-Ray**, **Amazon SNS** | Logs, metrics, custom business metrics (Embedded Metric Format), dashboard, alarms, e-mail notification, distributed tracing. |
| Automation | **Terraform**, **GitHub Actions** | Infrastructure as Code for the entire stack; CI on pull requests, CD on `main`. |

## 2.2 Request flows

**Create a link.** The user signs up or signs in on MicroURL's own screens, which call the Cognito API directly over HTTPS. The SPA calls `POST /api/links` on the CloudFront domain, and CloudFront forwards it to API Gateway with the secret `X-Origin-Verify` header. The JWT authorizer validates the token *before* Lambda runs. The `api` function checks the per-user rate limit, validates the URL and writes the link with a conditional put (`attribute_not_exists(code)`), so codes can never be overwritten.

**Follow a short link (hot path).** `GET /r/{code}` invokes `redirect`. It runs the per-IP rate-limit increment and the link lookup *in parallel*, sends a click event to SQS and returns **302**. A 302 is not cached by browsers, so every click is counted. Nothing else is written on this path.

**Process clicks.** Lambda polls SQS and passes batches of up to 100 events to `click-processor`. The function derives device, browser and OS from the user agent, stores rows with `BatchWriteItem` and increments each link's counter. Partial-batch responses retry only failed messages, and the DLQ catches poison messages. The sort key `ts#uuid` makes retries idempotent.

**View statistics.** `GET /api/links/{code}/stats?days=30` checks ownership, queries the link's partition and returns the time series, top countries, referrers and devices, and unique visitors. The dashboard draws them with Chart.js.

## 2.3 Data model

| Table | Keys | Notable attributes / features |
|------------|------------------------|--------------------------------------------------|
| `links` | PK `code` | `url, owner, createdAt, clicks, lastClickAt, expiresAt, title`; GSI `owner-index (owner, createdAt)`; point-in-time recovery |
| `clicks` | PK `code`, SK `ts#uuid` | `country, referrer, device, browser, os, ipHash`; TTL after 90 days |
| `ratelimit` | PK `scope#id#windowStart` | `hits` (atomic `ADD`); TTL about 2 minutes |

# 3. Service model and deployment model

## 3.1 Service model: FaaS on top of PaaS/SaaS-style managed services

The application is **Function-as-a-Service (FaaS)** at its core. Our code runs only as AWS Lambda functions, triggered by HTTP requests (via API Gateway) and by queue messages (via SQS). Everything else is a fully managed, **PaaS-style** service that we configure rather than operate: API Gateway, DynamoDB, SQS, CloudFront, S3. Cognito is effectively **SaaS** identity: we call its API, we never run an identity server. The end product, a URL shortener used through a browser, is itself delivered to users as **SaaS**.

We deliberately rejected **IaaS** (EC2 virtual machines, possibly behind an Auto Scaling group and load balancer):

| Criterion | IaaS (EC2 + ALB + RDS) | Serverless (chosen) |
|---------------|------------------------------------------|------------------------------------------|
| Idle cost | At least ~$40/month (2 × t4g.small + ALB + db.t4g.micro), even with no traffic | Near zero; pay per request |
| Scaling a viral spike | Auto Scaling reacts in minutes; we must size and tune it | Lambda adds instances in milliseconds; DynamoDB on-demand absorbs bursts |
| Patching / OS security | Our responsibility | AWS's responsibility (shared-responsibility line moves up) |
| High availability | Multi-AZ design and health checks needed | Multi-AZ by default |
| Team effort | Server config, AMIs, capacity planning | Focus on application logic and IaC |

Serverless fits the problem's spiky, read-heavy, short-request workload. A redirect is a ~20–50 ms operation that is ideal for a function. The main trade-offs are cold starts (mitigated by a small, dependency-free Node.js package on arm64: typically 200–400 ms on first invocation, single-digit ms when warm), vendor lock-in (limited by keeping business logic in plain, dependency-injected modules that are tested without AWS), and the 15-minute Lambda limit (irrelevant for this workload).

## 3.2 Deployment model: public cloud

The system is deployed on the **public cloud** (AWS, region `eu-north-1` Stockholm, with CloudFront's global edge network). Justification:

* A link shortener must be reachable by **anyone on the internet**, so a private cloud adds cost and nothing else.
* The data is low-sensitivity. Destination URLs are public by nature, and we store no raw IPs or personal data beyond the user's email in Cognito. There is therefore no regulatory reason for private or community cloud.
* Public cloud gives us pay-as-you-go pricing, managed services and global edge locations that a student team could not build itself.
* `eu-north-1` (Stockholm) was chosen because the course's AWS Organization only permits this region (a service control policy denies the others; see section 9). It also suits the project: it is an EU region, so data stays under GDPR jurisdiction, it runs on almost entirely renewable energy, it has some of the lowest prices in Europe, and every service we use is available there. CloudFront still serves users worldwide from its edge locations.

A **hybrid** model was considered unnecessary: there is no on-premises system to integrate with. Multi-cloud would multiply the operational effort without a clear benefit at this scale.

# 4. Security design

Security follows the AWS shared-responsibility model. AWS secures the infrastructure and managed runtimes; we secure identity, data, configuration and code.

## 4.1 Authentication and authorization

* **Cognito user pool** with email as username, verified email, a password policy (≥10 characters, mixed case, digits), optional TOTP MFA, and `prevent_user_existence_errors` (no user enumeration).
* The browser app is a **public Cognito client without a secret**. Sign-up, email verification (6-digit code), sign-in and password reset all happen on our own screens, which call the Cognito API directly over TLS (`USER_PASSWORD_AUTH`). The password never touches our backend. Cognito enforces the password policy, which the UI mirrors with a live checklist. Access tokens live 60 minutes; refresh tokens live 7 days and are revoked on sign-out. "Keep me signed in" decides whether tokens go to `localStorage` or only `sessionStorage`.
* **API Gateway JWT authorizer** validates every management request (signature against Cognito's JWKS, issuer, `client_id`, expiry) *before* our code runs. Invalid requests never reach Lambda.
* **Object-level authorization:** every read or delete checks `owner == sub`. Other users' links return 404 rather than 403, so codes cannot be probed. Deletes use a DynamoDB condition expression so the check is atomic.

## 4.2 Encryption in transit

* CloudFront redirects HTTP to HTTPS and enforces **TLS 1.2+** (`TLSv1.2_2021` policy). HTTP/2 and HTTP/3 are enabled.
* CloudFront → API Gateway uses `https-only` with TLSv1.2. CloudFront → S3 is signed with SigV4 (OAC).
* The S3 bucket policy **denies any request where `aws:SecureTransport = false`**.
* All AWS SDK calls from Lambda to DynamoDB and SQS use TLS endpoints.
* The managed *SecurityHeadersPolicy* adds HSTS, `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy` to responses.

## 4.3 Encryption at rest

| Data | Encryption |
|----------------------------------------------------|------------------------------------------------|
| DynamoDB tables (links, clicks, rate limits) | **Customer-managed KMS key**, automatic yearly rotation |
| Lambda environment variables (incl. origin secret, IP salt) | Same KMS key |
| SNS alert topic | Same KMS key (key policy allows CloudWatch to publish) |
| SQS queues | SSE-SQS |
| S3 static site / Terraform state | SSE-S3 / SSE-KMS, versioning on |

*Evidence to insert:* DynamoDB → table → *Additional settings → Encryption* showing the CMK alias; KMS key page showing rotation enabled.

## 4.4 Least-privilege IAM

Each Lambda has **its own role**, with permissions generated by Terraform:

| Function | Allowed actions (resource-scoped) |
|----------------------|------------------------------------------------------------------------------|
| `api` | `GetItem/PutItem/DeleteItem` on `links`; `Query` on `links/index/owner-index` and `clicks`; `UpdateItem` on `ratelimit` |
| `redirect` | `GetItem` on `links`; `UpdateItem` on `ratelimit`; `SendMessage` on the clicks queue |
| `click-processor` | `BatchWriteItem/PutItem` on `clicks`; `UpdateItem` on `links`; receive/delete on the clicks queue |
| all | KMS use **only via DynamoDB or Lambda** (`kms:ViaService` condition); logs only to their own log group; X-Ray put |

The redirect function, which is exposed to anonymous internet traffic, **cannot write links, read click data or delete anything**. A compromised function therefore has a small blast radius.

The **CI/CD deploy role** is assumed through GitHub OIDC. No long-lived access keys exist. Its trust policy only allows the team repository's `main` branch, the `production` environment and pull requests. Its permissions are limited to resources prefixed with the project name wherever the service supports resource-level scoping.

## 4.5 Application and network hardening

* **Origin verification:** CloudFront adds a random 40-character `X-Origin-Verify` header, which Lambdas compare in constant time. Calling the raw `execute-api` URL returns **403**, so attackers cannot bypass CloudFront, WAF or geo headers. The deploy pipeline's smoke test asserts this.
* **Input validation:** only `http`/`https` URLs of at most 2048 characters. URLs with embedded credentials, localhost, private or link-local IPs (e.g. `169.254.169.254`) and links pointing back to the shortener (redirect loops) are rejected. Aliases must match `[A-Za-z0-9_-]{3,32}` and cannot use reserved words.
* **Privacy by design:** raw IP addresses are never stored. A salted SHA-256 hash is kept for unique-visitor counts, and click rows expire after 90 days through TTL.
* The dashboard builds DOM nodes with `textContent` (no `innerHTML` with user data), which prevents stored XSS through link titles or URLs.
* **Fuzz testing with SecLists:** `scripts/seclists-fuzz.mjs` sends 81,974 payloads from the SecLists wordlists (XSS, SQL/NoSQL injection, path traversal, command injection, format strings, template injection, Unicode and "naughty strings") through the create, redirect and stats handlers: 491,844 requests, **0 server errors** and no non-HTTP link ever stored or redirected to. Rendering 584 XSS payloads as link titles in the real dashboard injected 0 elements and executed 0 scripts. The run found that IPv4-mapped IPv6 addresses (`[::ffff:127.0.0.1]`), `localhost.` and `[::]` slipped past the private-address filter; these are now blocked and covered by a unit test.

## 4.6 Rate limiting (abuse protection)

| Layer | Mechanism | Limit (default) |
|-------------|-------------------------------------------|-------------------------------------------|
| 0: edge (optional) | AWS WAF rate-based rule per IP | 2000 requests / 5 min |
| 1: gateway | API Gateway token bucket | 1000 rps (burst 2000) overall; 20 rps on `POST /api/links` |
| 2: application | DynamoDB fixed-window counter (`UpdateItem ADD` is atomic) | 20 link creations / min / user; 300 redirects / min / IP |

Layer 2 responds with **429**, `Retry-After`, and `X-RateLimit-Limit/Remaining/Reset` headers, and emits a `RateLimited` custom metric that drives an alarm (section 6).

# 5. Scaling design and load-test evidence

## 5.1 How the system scales

* **Lambda** creates new execution environments automatically per concurrent request (default account limit 1000 concurrent). No scaling policy is needed.
* **DynamoDB on-demand** adapts instantly to up to double the previous peak and scales further within minutes. Keys are spread evenly: short codes are random, and rate-limit keys include the time window.
* **SQS decouples** the write-heavy analytics from redirects. During a spike the queue absorbs the backlog. `maximum_concurrency = 10` on the event source mapping deliberately caps the processor so it does not overload DynamoDB, and batching (up to 100 messages) cuts invocations and write requests.
* **CloudFront** serves static assets from edge caches. Only API and redirect requests travel to the region.

## 5.2 Load test

*Tool:* Grafana k6 (`loadtest/k6-redirect.js`), run from *[laptop / EC2 instance, location]*.

| Scenario | Profile | Purpose |
|-------|--------------------------------------------------|-------------------------------------------|
| Scale | Ramping arrival rate 10 → 50 → 200 → 400 req/s over 5.5 min, realistic mix of user agents and referrers; per-IP limit temporarily raised | Show auto-scaling, latency and error rate under load |
| Abuse | Constant 50 req/s from one IP for 3 min, default limits | Show rate limiting and the alarm |

*Results (fill in from your run):*

| Metric | Scale test | Abuse test |
|-----------------------------------------------------|-----------------------|------------------------|
| Total requests | *[…]* | *[…]* |
| Peak throughput | *[… req/s]* | 50 req/s |
| Redirect latency p50 / p95 / p99 (k6) | *[… / … / … ms]* | – |
| Error rate (non 302/429) | *[… %]* | *[… %]* |
| 429 responses | ~0 | *[… (≈ 85–90 %)]* |
| Peak Lambda concurrency (redirect) | *[…]* | *[…]* |
| SQS max backlog / oldest message | *[… msgs / … s]* | – |
| Lambda throttles / 5xx | *[0 / 0]* | *[0 / 0]* |

*Figures to insert:*

* **Figure 2.** k6 end-of-test summary (terminal screenshot).
* **Figure 3.** Requests per minute vs. Lambda concurrent executions (`loadtest/chart.html`). Concurrency should rise and fall with load, which shows scaling without any configuration.
* **Figure 4.** CloudWatch dashboard during the test (latency p95, SQS backlog draining, DynamoDB consumed capacity).

*Interpretation (adapt to your numbers):* throughput increased about 40× while p95 latency stayed below *[…]* ms. Lambda concurrency followed demand automatically, from *[…]* to *[…]*, and returned to zero afterwards. Because cost tracks requests, the test costs only cents. The click backlog in SQS peaked at *[…]* messages and drained within *[…]* s, which confirms that analytics writes never slowed redirects.

# 6. Monitoring and alerting

## 6.1 Dashboard

A CloudWatch dashboard (`url-shortener-prod`), defined in Terraform, shows:

* **Business metrics** (custom, via Embedded Metric Format in Lambda logs, so no extra API calls): `RedirectServed`, `LinkCreated`, `RateLimited`, `RedirectNotFound`.
* **API Gateway:** requests, 4xx, 5xx; latency p50/p95/p99 with the alarm threshold drawn on the chart.
* **Lambda:** concurrent executions per function (the scaling graph), invocations, errors, throttles, p95 duration.
* **SQS:** messages enqueued, backlog, age of oldest message, DLQ depth.
* **DynamoDB:** consumed read and write capacity per table.
* **CloudFront:** global requests and 4xx/5xx error rates.
* An **alarm status** widget for all alarms.

Structured JSON logs (Lambda) and API Gateway access logs (request ID, route, status, latency, IP, authorizer errors) are kept for 14 days and can be queried with Logs Insights. X-Ray active tracing shows the per-request breakdown (API Gateway → Lambda → DynamoDB/SQS).

## 6.2 Alarms (all → SNS topic → e-mail)

| Alarm | Condition | Why |
|-----------------------------------------|-------------------------------|---------------------------|
| `api-5xx` | > 5 server errors/min in 2 of 5 minutes | Broken deployment or dependency |
| `api-latency-p95` | p95 > 1000 ms for 3 minutes | User-visible slowness |
| `api-errors`, `redirect-errors`, `processor-errors` | any Lambda error in 5 min | Code faults |
| `rate-limited-spike` | > 50 rate-limited requests in 1 min | Abuse / bot flood (**demo alert**) |
| `clicks-dlq` | DLQ has ≥ 1 message | Click events are being lost |
| `clicks-backlog` | oldest SQS message > 5 min | Analytics falling behind |

*Evidence to insert:* **Figure 5.** the `rate-limited-spike` alarm in *In alarm* state during the abuse test, with its graph. **Figure 6.** the notification e-mail received. **Figure 7.** the alarm returning to *OK*.

# 7. Automation: CI/CD and Infrastructure as Code

* **Terraform** describes the whole stack (~70 resources): KMS, DynamoDB, SQS, Lambda, IAM, API Gateway, Cognito, S3, CloudFront, WAF, CloudWatch and SNS. Nothing is created by clicking in the console. A separate `bootstrap` stack creates the encrypted, versioned remote-state bucket (with S3-native state locking) and the GitHub OIDC deploy role. Rebuilding the whole environment in a new account takes two `terraform apply` commands.
* **GitHub Actions**
  * `ci.yml` (pull requests): unit and handler tests (15 tests with in-memory fakes covering validation, rate limiting, ownership, redirect, queue failure and processor idempotency), syntax check, `terraform fmt -check` and `terraform validate`.
  * `deploy.yml` (push to `main`): tests → OIDC login → `terraform plan` → `terraform apply` of the saved plan → CloudFront invalidation → smoke test (health check, site 200, **direct API must return 403**).
  * Deploys are serialized with a concurrency group, and the `production` environment can require manual approval.

*Evidence to insert:* **Figure 8.** a successful pipeline run showing all steps. **Figure 9.** the Terraform plan output for a small change.

# 8. Monthly cost estimate

Assumed workload: **1,000,000 redirects/month** (~0.4 req/s average, spikes to hundreds per second), 20,000 links created, 50,000 dashboard API calls, 500 monthly active users, 90-day click retention. Unit prices shown are AWS list prices (Stockholm prices are within a few percent of these). *Confirm the figures in the AWS Pricing Calculator and attach the exported estimate link and screenshot as required.*

| Service | Usage assumption | Monthly (list price) |
|------------------------|---------------------------------------------------------|-------------------|
| API Gateway HTTP API | 1.07 M requests × $1.00/M | $1.07 |
| Lambda (arm64) | 1.12 M requests ($0.20/M) + ~15,500 GB-s ($0.0000133/GB-s) | $0.43 |
| DynamoDB on-demand | 2.14 M write units ($0.625/M) + 0.9 M read units ($0.125/M) + ~1 GB storage ($0.25/GB) | $1.70 |
| SQS | ~1.1 M requests ($0.40/M) | $0.44 |
| CloudFront | 1.15 M HTTPS requests ($0.01/10k) + ~2 GB transfer ($0.085/GB) | $1.32 |
| S3 | < 1 MB stored, ~80k GET requests via CloudFront | $0.05 |
| Cognito (Essentials/Lite) | 500 MAU (first 10,000 free) | $0.00 |
| KMS | 1 customer-managed key + requests | $1.03 |
| CloudWatch | 1 dashboard ($3), 8 alarms ($0.80), ~9 custom metrics ($2.70), ~2 GB logs ($1.00) | $7.50 |
| X-Ray, SNS e-mail | within always-free allowances at default sampling | $0.00 |
| **Total** | | **≈ $13.50 / month** |
| *With AWS free tier* | CloudFront, CloudWatch, SQS, Lambda allowances | *≈ $3 / month* |
| *Optional WAF* | Web ACL $5 + 2 rules $2 + $0.60/M requests | *+ $7.70* |

**Scaling cost:** each extra million redirects adds about **$4.70** (API Gateway $1.00, CloudFront $1.10, DynamoDB $1.30, Lambda $0.40, SQS $0.40, logs $0.50). Fixed costs (dashboard, alarms, metrics, KMS) dominate at low traffic. An EC2-based design would cost at least ~$40/month even when idle.

**How to reduce the cost**

1. **Observability is ~55 % of the bill.** Stay within the free 3 dashboards and 10 custom metrics, cut log retention to 7 days and log only errors in production.
2. **Pre-aggregate statistics** into daily counters and keep raw clicks for 30 days instead of 90. This saves storage and makes stats reads O(days).
3. **Cache hot redirects at the edge** for ~60 s and count those clicks from CloudFront logs. Most viral traffic would then never reach API Gateway or Lambda.
4. **Use provisioned DynamoDB capacity with auto scaling** once traffic is steady (50–70 % cheaper for constant load). Above ~15 M redirects/month, replace the per-click rate-limit write with WAF's rate rule.
5. **Right-size and commit:** tune Lambda memory with Lambda Power Tuning (arm64 is already ~20 % cheaper), consider a Compute Savings Plan, and set an **AWS Budgets** alert (e.g. $20/month).

# 9. Challenges and lessons learned

*Edit this section to match your team's real experience. The points below are the problems this design solves and are likely discussion topics in the Q&A.*

* **Counting clicks without slowing redirects.** Writing clicks synchronously added a DynamoDB write to every redirect and made redirects fail whenever analytics failed. Moving clicks to SQS decoupled them; a unit test checks that redirects still work when SQS is down. *Lesson: keep the latency-critical path minimal.*
* **301 vs. 302.** Browsers cache 301 responses, so repeat clicks went uncounted. We switched to 302 with `no-store`.
* **Real client IP and country behind CloudFront.** API Gateway only sees CloudFront's address. We read the `CloudFront-Viewer-Address`/`-Country` headers, forwarded by the *AllViewerExceptHostHeader* policy. Forwarding `Host` breaks API Gateway.
* **The forgotten public endpoint.** The `execute-api` URL let anyone bypass CloudFront and WAF. The secret origin header closes it, and the pipeline's smoke test verifies the 403.
* **Race-free rate limiting.** A read-then-write counter races across concurrent Lambdas. DynamoDB's atomic `ADD` solves this, and TTL cleans up old windows. We accepted the fixed window's up-to-2× burst at window edges in exchange for simplicity.
* **Load-testing our own limiter.** A single k6 machine is one IP, so the per-IP limit blocked the scale test. We made the limit a Terraform variable and split the test into *scale* and *abuse* modes.
* **Organization guardrails.** Our first deployment to `us-east-1` failed with "explicit deny in a service control policy" even though our IAM user had AdministratorAccess. The course's AWS Organization restricts accounts to one region, and SCPs override IAM permissions. We made the region a Terraform variable, moved the stack to `eu-north-1`, and made the us-east-1 provider (only needed for the optional WAF) make no API calls by default. *Lesson: IAM permissions are only the upper bound inside the limits the organization sets.*
* **Alarms that never notified.** CloudWatch cannot publish to an SNS topic encrypted with the AWS-managed key. We switched the topic to our customer-managed key and added a key-policy statement for CloudWatch.
* **Terraform dependency cycles and CI secrets.** Cognito and Lambda need the CloudFront domain, while CloudFront needs the API. We pointed CloudFront at the API resource, not its integrations, and generated `config.js` from Terraform. GitHub OIDC replaced long-lived AWS keys.

**Next steps:** a custom domain with ACM, QR codes, malicious-URL screening (Google Safe Browsing), pre-aggregated statistics and multi-region DynamoDB global tables.

# 10. Team contributions

| Member (ID) | Main responsibilities | Evidence (commits / PRs) | Share |
|--------------|--------------------------------------------------------|----------------------|-------|
| *[Name 1 (ID)]* | *e.g. Terraform: networking, CloudFront, S3, WAF; cost estimate* | *[links]* | *[25 %]* |
| *[Name 2 (ID)]* | *e.g. Lambda back end: API, redirect, rate limiter; unit tests* | *[links]* | *[25 %]* |
| *[Name 3 (ID)]* | *e.g. Front-end dashboard, sign-up/sign-in UX, analytics charts* | *[links]* | *[25 %]* |
| *[Name 4 (ID)]* | *e.g. Monitoring dashboard and alarms, k6 load test, CI/CD pipeline, report* | *[links]* | *[25 %]* |

# References

* AWS pricing pages for Lambda, API Gateway, DynamoDB, SQS, CloudFront, CloudWatch, KMS and Cognito (accessed *[date]*).
* AWS Pricing Calculator estimate: *[shareable link]*
* AWS Well-Architected Framework, Serverless Applications Lens.

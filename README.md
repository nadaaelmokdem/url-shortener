<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:0a0a0a,100:2f6bff&height=220&section=header&text=MicroURL&fontSize=72&fontColor=ffffff&fontAlignY=38&desc=Short%20links%20with%20real%20analytics&descAlignY=58&descSize=20&animation=fadeIn" width="100%" alt="MicroURL" />

<a href="https://d1bmjb321goiov.cloudfront.net">
  <img src="https://readme-typing-svg.demolab.com?font=Inter&weight=600&size=22&duration=2600&pause=900&color=2F6BFF&center=true&vCenter=true&width=640&lines=Shorten+any+link+in+one+click;See+who+clicks%2C+when+and+where;Watch+clicks+arrive+live;100%25+serverless+on+AWS" alt="Shorten any link. See who clicks. Watch it live." />
</a>

<br/>

[![CI](https://github.com/nadaaelmokdem/url-shortener/actions/workflows/ci.yml/badge.svg)](https://github.com/nadaaelmokdem/url-shortener/actions/workflows/ci.yml)
[![Deploy](https://github.com/nadaaelmokdem/url-shortener/actions/workflows/deploy.yml/badge.svg)](https://github.com/nadaaelmokdem/url-shortener/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f6bff.svg)](LICENSE)
![AWS](https://img.shields.io/badge/AWS-serverless-FF9900?logo=amazonwebservices&logoColor=white)
![Terraform](https://img.shields.io/badge/IaC-Terraform-7B42BC?logo=terraform&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)

**[Live demo](https://d1bmjb321goiov.cloudfront.net)** · **[Architecture](#architecture)** · **[Quick start](#quick-start)** · **[API](#api)** · **[Report](docs/REPORT.md)**

</div>

---

## Overview

**MicroURL** turns long links into short ones and tells you how they perform. Each click is counted, and you can see where it came from, on which device, and when. The dashboard updates **live** while people click.

It runs entirely on managed AWS services. There are no servers to patch, it scales from zero to thousands of requests per second on its own, and it costs a few dollars a month at small scale.

## Features

| | |
|---|---|
| **Instant short links** | Random 7-character codes or your own alias, with an optional title and expiry date. |
| **Real analytics** | Clicks over time, countries, referrers, devices, browsers and unique visitors, filtered by 7, 30 or 90 days. |
| **Live click counter** | New clicks are pushed to your dashboard over WebSockets the moment they're processed. |
| **QR codes** | Every link gets a scannable QR code you can download as a PNG. |
| **Accounts** | Sign up, email verification, sign in and password reset, powered by Amazon Cognito. |
| **Fast redirects** | Analytics are written off the hot path through a queue, so a redirect is one lookup and one `302`. |
| **Abuse protection** | Three layers of rate limiting, origin locking, and blocking of private and internal addresses. |
| **Privacy first** | Visitor IPs are never stored. Only a salted hash is kept to count unique visitors. |

## Architecture

```mermaid
flowchart LR
    V([Visitor]) -->|HTTPS| CF[CloudFront]
    U([Link owner]) -->|HTTPS| CF
    CF -->|static site| S3[(S3)]
    CF -->|/r/* and /api/*| GW[API Gateway<br/>HTTP API]
    GW -->|/r/code| R[Redirect λ]
    GW -->|/api/* + JWT| A[API λ]
    U -.->|sign in| COG[Cognito]
    R -->|lookup| L[(DynamoDB<br/>links)]
    R -->|click event| Q[[SQS queue]]
    Q -->|batches of 100| P[Processor λ]
    P --> C[(DynamoDB<br/>clicks)]
    P --> L
    P -->|new totals| WS[API Gateway<br/>WebSocket]
    WS -.->|live update| U
    A --> L
    A --> C
```

**Life of a click**

1. A visitor opens `/r/{code}`. CloudFront forwards the request to API Gateway with a secret origin header.
2. The **Redirect Lambda** checks the rate limit and looks up the link at the same time, queues a click event in **SQS**, and returns `302`.
3. The **Processor Lambda** reads the queue in batches. It parses the browser, device, country and referrer, stores the click and increments the counter.
4. It then pushes the new total to the owner's open dashboards through the **WebSocket API**, and the number rolls up on screen.

## Tech stack

| Layer | Services |
|---|---|
| Edge | CloudFront, optional AWS WAF |
| Compute | AWS Lambda (Node.js 22, arm64), API Gateway HTTP and WebSocket APIs |
| Data | DynamoDB (on-demand), SQS with a dead-letter queue, S3 |
| Identity | Amazon Cognito with a JWT authorizer |
| Security | KMS customer-managed key, least-privilege IAM, TLS 1.2+ |
| Observability | CloudWatch dashboard, 9 alarms, SNS email alerts, X-Ray |
| Delivery | Terraform, GitHub Actions with OIDC (no stored AWS keys) |
| Frontend | Vanilla JS and CSS, Chart.js |

## Quick start

**Prerequisites:** an AWS account, [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), [Terraform 1.10+](https://developer.hashicorp.com/terraform/install) and Node.js 22.

```bash
git clone https://github.com/nadaaelmokdem/url-shortener.git
cd url-shortener && npm install && npm test
```

**1. Bootstrap, once per account.** This creates the encrypted state bucket and the GitHub deploy role.

```bash
cd bootstrap && terraform init
terraform apply -var="github_repo=<owner>/<repo>"
```

**2. Deploy the app.**

```bash
cd ../infra
cp backend.hcl.example backend.hcl            # set bucket = <state_bucket>
cp terraform.tfvars.example terraform.tfvars  # set alert_email
terraform init -backend-config=backend.hcl
terraform apply
```

Open the `app_url` output and create an account. Confirm the SNS email you receive so alerts reach you.

<details>
<summary><b>Deploy automatically with GitHub Actions</b></summary>

<br/>

Add these under **Settings → Secrets and variables → Actions → Variables**:

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | `deploy_role_arn` from bootstrap |
| `TF_STATE_BUCKET` | `state_bucket` from bootstrap |
| `ALERT_EMAIL` | email address for alarms |
| `AWS_REGION` | `eu-north-1` (optional) |

Then create an environment named `production`.

- **Pull requests** run tests, `terraform fmt` and `terraform validate`.
- **Pushes to `main`** run tests, plan, apply, invalidate the CloudFront cache, and finish with a smoke test.

Credentials are short-lived and come through OIDC. No AWS keys are stored in GitHub.

</details>

## API

All `/api/*` routes need a Cognito access token in `Authorization: Bearer <token>`.

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/links` | Create a link: `{ url, alias?, title?, expiresAt? }` |
| `GET` | `/api/links` | List your links |
| `GET` | `/api/links/{code}` | Get one link |
| `GET` | `/api/links/{code}/stats?days=30` | Time series, countries, referrers, devices, browsers, unique visitors |
| `DELETE` | `/api/links/{code}` | Delete a link |
| `GET` | `/r/{code}` | Public redirect: `302`, or `404`, `410` (expired) or `429` (rate limited) |
| `GET` | `/api/health` | Health check |

<details>
<summary><b>Example with curl</b></summary>

<br/>

```bash
curl -X POST "$URL/api/links" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"url":"https://aws.amazon.com/lambda/","alias":"lambda-docs"}'
```

```bash
curl -sI "$URL/r/lambda-docs"
```

</details>

## Security

- **Encryption everywhere.** HTTPS only with TLS 1.2+. DynamoDB, SQS, SNS, S3 and Lambda environment variables are encrypted at rest with a rotating KMS key.
- **Least privilege.** Each Lambda has its own role, scoped to the exact tables, indexes and queues it uses.
- **Origin locking.** The backend rejects any request that didn't come through CloudFront.
- **Rate limiting.** API Gateway throttling, per-user and per-IP limits in DynamoDB that return `429` with `Retry-After`, and optional AWS WAF.
- **Safe destinations.** Only `http` and `https` links are accepted. Private, loopback and cloud-metadata addresses are blocked, including encoded tricks such as `0x7f000001` and `[::ffff:127.0.0.1]`.
- **Fuzz tested.** Attack payloads from [SecLists](https://github.com/danielmiessler/SecLists) payloads (XSS, SQL and NoSQL injection, path traversal) run against the handlers. See `scripts/seclists-fuzz.mjs`.

## Scalability and monitoring

Lambda, on-demand DynamoDB and SQS scale automatically. The included [k6](https://k6.io) test ramps to about **400 redirects per second** and fails if more than 1% of requests error or the p95 latency goes above 500 ms.

```bash
k6 run -e BASE_URL=$URL -e CODE=lambda-docs loadtest/k6-redirect.js
```

The CloudWatch dashboard tracks traffic, p50, p95 and p99 latency, Lambda concurrency, queue backlog and rate-limit hits. **9 alarms** send email through SNS, and the abuse test (`-e MODE=abuse`) triggers one on purpose so you can watch it fire.

## Cost

| Usage | Monthly cost |
|---|---|
| Inside the AWS free tier | about **$3** |
| 1 million redirects, list price | about **$14** |
| Each additional million redirects | about **$4.70** |

The full breakdown is in the [report](docs/REPORT.md).

<details>
<summary><b>Project structure</b></summary>

<br/>

```
src/          Lambda code: handlers, app logic, shared libraries
frontend/     Static dashboard (HTML, CSS, JS)
infra/        Terraform for the whole application
bootstrap/    One-time Terraform: state bucket and GitHub OIDC role
loadtest/     k6 scripts and a chart page for results
scripts/      Demo checks, metrics export, fuzz testing
test/         Unit and handler tests (no AWS needed)
docs/         Architecture diagram and project report
```

</details>

<details>
<summary><b>Tear down</b></summary>

<br/>

```bash
terraform -chdir=infra destroy
```

The KMS key is scheduled for deletion after 7 days. Empty the state bucket before destroying the bootstrap stack.

</details>

## License

Released under the [MIT License](LICENSE).

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:2f6bff,100:0a0a0a&height=110&section=footer" width="100%" alt="" />

</div>

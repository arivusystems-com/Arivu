# AMDS and inbound parser on OCI

Companion to [OCI_VM_DEPLOYMENT.md](./OCI_VM_DEPLOYMENT.md). That runbook builds the CRM only: MongoDB, Redis, Object Storage, the API pool, the Worker pool, and the load balancer for `api.arivusystems.com`.

AMDS and the inbound parser live in a separate repository. Do not install them on an API instance, a Worker instance, `arivu-mongo`, or `arivu-redis`. Do not point either service at Arivu’s MongoDB or Redis.

Start this runbook only after the CRM API load balancer and `api.arivusystems.com` are up. The VMs can be created earlier. Wiring and smoke tests need the CRM webhook URLs.

Region `ap-hyderabad-1`. Compartment `arivu-production`. VCN `arivu-vcn`. Private subnet `10.0.1.0/24`. Public subnet `10.0.0.0/24`. Image **Canonical Ubuntu 24.04**. AMD flexible shape, not Ampere. SSH key `~/.ssh/arivu_oci.pub`. Bastion `arivu-bastion`, username `ubuntu`.

Replace every `<…>` placeholder before you run a command or save a secret. Do not commit env files, Vault secret contents, or private keys.

## What you are building

| VM | Public IPv4 | Who may connect | Data on this VM |
|----|-------------|-----------------|-----------------|
| `arivu-amds` | None | API and Worker, TCP 8080 | Postgres, localhost only |
| `arivu-parser` | One reserved address | Internet, TCP 25 only. API and Worker, TCP 3000 | MongoDB, localhost only |

| Order | What you create | How many |
|------:|-----------------|----------|
| 1 | NSGs `nsg-amds` and `nsg-parser`, plus one extra rule on `nsg-api` | — |
| 2 | `arivu-amds` | 1. Not an instance pool. |
| 3 | `arivu-parser` | 1. Not an instance pool. |
| 4 | Vault secrets `arivu-amds-env` and `arivu-parser-env` | 2 |
| 5 | MX for `reply.arivusystems.com` | 1 |
| 6 | CRM env and Control Plane parser URL | — |

OCI Email Delivery SMTP on the CRM is unchanged. That path is system mail (OTP, notifications). AMDS is product outbound mail. The parser is inbound mail.

## 0. Confirm in the mail repository

This CRM repository does not define those processes. Before cloud-init or a manual install, confirm all of the following in the AMDS and parser repository:

- AMDS listens on port **8080** (gateway) and runs a worker process.
- AMDS uses its own Postgres. This plan installs Postgres on `arivu-amds`. If that repository requires a separate database host, stop and add that VM before continuing. Do not use `arivu-mongo`.
- The parser HTTP API listens on port **3000**.
- The parser uses its own MongoDB. This plan installs MongoDB on `arivu-parser`, bound to localhost. Do not use `arivu-mongo`.
- The env var names for raw `.eml` object storage. The CRM webhook contract stores `rawMimePath` in OCI Object Storage. Give the parser its own bucket or prefix, not `arivu-production`.

Also copy the production env keys that repository already expects (`AMDS_API_KEY`, `WEBHOOK_SIGNING_SECRET`, `ARIVU_WEBHOOK_URL`, `CRM_API_KEY`, `CRM_WEBHOOK_URL`, `CRM_WEBHOOK_SECRET`). The names below match [ARIVU-INTEGRATION.md](./ARIVU-INTEGRATION.md), [CRM_PROVISIONING_API.md](./CRM_PROVISIONING_API.md), and [INBOUND_PARSER_CRM_INTEGRATION.md](../server/docs/INBOUND_PARSER_CRM_INTEGRATION.md).

## 1. Network security groups

The CRM runbook already created `nsg-bastion`, `nsg-mongo`, `nsg-redis`, `nsg-api`, `nsg-worker`, and `nsg-lb`. Add two groups in `arivu-production`, then add rules. A rule can name another group only after that group exists.

| NSG | Ingress |
|-----|---------|
| `nsg-amds` | TCP 22 from `10.0.0.0/24`. TCP 8080 from `nsg-api` and `nsg-worker`. |
| `nsg-parser` | TCP 22 from `10.0.0.0/24`. TCP 25 from `0.0.0.0/0`. TCP 3000 from `nsg-api` and `nsg-worker`. |

On `nsg-api`, add ingress TCP **5000** from `nsg-amds`. AMDS posts delivery webhooks to the API’s private IP. The parser does not need this rule. It posts to the public CRM URL.

`10.0.0.0/24` is the public subnet, where the bastion sits. That allows a bastion session to reach SSH. It does not open SSH to the internet.

Leave the default egress rule (all protocols to `0.0.0.0/0`) on both new NSGs. The parser must reach `https://api.arivusystems.com`. Both VMs must reach Object Storage and package mirrors through the NAT gateway and the service gateway that the CRM VCN already has.

No NSG rule for Postgres or for the parser’s MongoDB. Both listen on localhost.

### Check

- `nsg-amds` and `nsg-parser` exist.
- `nsg-api` allows TCP 5000 from `nsg-amds`.
- Nothing allows TCP 8080 or TCP 3000 from `0.0.0.0/0`.

## 2. AMDS VM

One VM. No public IPv4 address. Do not put it in an instance pool.

Private IP example used below: `10.0.1.20`. Use the private IP the console shows if it differs.

### Create the VM

1. Navigation menu → **Compute** → **Instances** → **Create instance**.
2. Name: `arivu-amds`. Compartment: `arivu-production`.
3. Placement: availability domain `AD-1`. Any fault domain.
4. Image: **Canonical Ubuntu 24.04**.
5. Shape: AMD flexible. **1 OCPU**, **8 GB** memory. Raise this only after mail volume requires it.
6. Networking: VCN `arivu-vcn`, subnet the **private** subnet. **Do not assign a public IPv4 address**. NSG `nsg-amds`. If the form also requires a security list, keep the default private list and remove any rule that allows SSH from `0.0.0.0/0`. NSG and security-list rules are combined: a packet is allowed when either one allows it.
7. Add SSH key: paste `~/.ssh/arivu_oci.pub`.
8. Boot volume: 50 GB.
9. Create. Wait until **Running**. Copy the private IP.
10. Instance → **Oracle Cloud Agent** → enable the **Bastion** plugin.

### Data disk

1. **Storage** → **Block Volumes** → **Create Block Volume**.
2. Name: `arivu-amds-data`. Size: 50 GB. Same availability domain as the VM.
3. Attach to `arivu-amds`. Attachment type: **Paravirtualized**.

Open a bastion session, then:

```bash
lsblk
sudo mkfs.xfs /dev/oracleoci/oraclevdb
sudo mkdir -p /var/lib/postgresql
echo '/dev/oracleoci/oraclevdb /var/lib/postgresql xfs defaults,noatime 0 2' | sudo tee -a /etc/fstab
sudo mount -a
```

Confirm the device name with `lsblk` before `mkfs`. The new disk has no mount and is about 50 GB. A wrong device wipes the boot disk.

Install Postgres from the AMDS repository’s version pin. Bind it to `127.0.0.1` only. Data directory on the block volume.

Install the AMDS gateway and worker from that repository. The gateway listens on `10.0.1.20:8080` (the private IP, or `0.0.0.0` — the NSG is what keeps it off the internet). It must not listen on a public address. This VM has no public address.

### AMDS environment

Store this in Vault as `arivu-amds-env` (vault `arivu-secrets`, same vault as the CRM). On the VM, the file is `/etc/arivu/amds.env`, mode `640`, owner root, group the service account that repository uses.

```bash
ARIVU_WEBHOOK_URL=http://<API_PRIVATE_IP>:5000/api/internal/webhooks/amds
WEBHOOK_SIGNING_SECRET=<openssl rand -hex 32>
AMDS_API_KEY=<openssl rand -hex 32>
```

`<API_PRIVATE_IP>` is one current API instance in the pool, port 5000. When you grow the API pool, prefer the load-balancer private address if you add one later. Until then, a single API private IP is correct while the API pool size is 1. After the pool is 2, point `ARIVU_WEBHOOK_URL` at `https://api.arivusystems.com/api/internal/webhooks/amds` so either API instance can receive the webhook. The public route is already served by the CRM. The private rule in section 1 remains valid for the size-1 period.

[ARIVU-INTEGRATION.md](./ARIVU-INTEGRATION.md) allows HTTPS with a self-signed certificate on this private hop. Use `https://<API_PRIVATE_IP>:5000/...` once the API presents TLS on port 5000. The CRM API behind the OCI load balancer terminates TLS on the load balancer, so port 5000 on the VM is HTTP. Use the `http://` URL above while pool size is 1.

Copy any other keys that repository requires (database URL, SMTP relay, OCI Email Delivery if AMDS sends through it). Do not put Arivu’s `JWT_SECRET`, `MONGODB_URI`, or `REDIS_URL` in this file.

### Check

From a bastion session on an API VM (or any host in `nsg-api`):

```bash
curl -fsS http://10.0.1.20:8080/health
```

Use the health path that repository actually exposes if it is not `/health`.

From a machine that is not in `nsg-api` or `nsg-worker`, TCP 8080 to `10.0.1.20` must fail. The VM must have no public IP.

## 3. Inbound parser VM

One VM. One reserved public IPv4, used only for SMTP. Do not put it in an instance pool.

Private IP example: `10.0.1.30`.

### Reserved public IP

1. **Networking** → **IP management** → **Reserved public IPs** → **Reserve public IP**.
2. Name: `arivu-parser-smtp`. Compartment: `arivu-production`.
3. Attach it when you create the instance. Do not use an ephemeral address. The MX record must survive a stop or rebuild.

### Create the VM

1. Name: `arivu-parser`. Compartment: `arivu-production`.
2. Image: **Canonical Ubuntu 24.04**. Shape: AMD flexible, **1 OCPU**, **8 GB**.
3. Networking: VCN `arivu-vcn`, **private** subnet. Assign the reserved public IP `arivu-parser-smtp`. NSG `nsg-parser`.
4. Same security-list rule as AMDS: remove SSH from `0.0.0.0/0` if a public security list is attached. A public IP plus a wide SSH rule exposes SSH even when the NSG does not.
5. SSH key: `~/.ssh/arivu_oci.pub`. Boot volume: 50 GB.
6. Enable the Bastion plugin.

### Data disk

Block volume `arivu-parser-data`, 50 GB, paravirtualized, mounted at `/var/lib/mongodb` with the same `lsblk` / `mkfs.xfs` / `fstab` sequence as section 2. Confirm the device before `mkfs`.

Install MongoDB from the parser repository’s version pin. Bind it to `127.0.0.1` only.

Install the parser HTTP API. It listens on port **3000** on the private IP. The NSG allows 3000 only from `nsg-api` and `nsg-worker`.

Port **25** must accept SMTP from the internet. That is how Gmail and Microsoft 365 deliver mail to `*@reply.arivusystems.com`. Do not open 3000, 587, or 443 on this NSG unless that repository has a separate public listener you have reviewed.

### Parser environment

Vault secret `arivu-parser-env`. On the VM: `/etc/arivu/parser.env`, mode `640`.

```bash
CRM_API_KEY=<openssl rand -hex 32>
CRM_WEBHOOK_URL=https://api.arivusystems.com/api/webhooks/arivu/inbound-email
CRM_WEBHOOK_SECRET=<openssl rand -hex 32>
```

`CRM_WEBHOOK_SECRET` is the same value the CRM stores as the inbound-parser webhook HMAC secret (`ARIVU_WEBHOOK_SECRET` when set via env). `CRM_API_KEY` is the same value the CRM stores as the parser API key.

Raw MIME goes to Object Storage under a bucket or prefix that is not `arivu-production`. Create the bucket in `arivu-production`, region `ap-hyderabad-1`, private. Attach a dynamic group to this instance (`arivu.role` = `parser`) and a policy that allows that group to write objects in that bucket only. Use the credential style that repository already uses (instance principal or customer secret keys). Do not reuse the CRM `STORAGE_ACCESS_KEY`.

### Check

From an API VM:

```bash
curl -fsS http://10.0.1.30:3000/health
```

Use that repository’s health path if it differs.

From the public internet, TCP 3000 to the reserved public IP must fail. TCP 25 to that IP must connect.

## 4. DNS

At the DNS host for `arivusystems.com`:

| Name | Type | Value |
|------|------|--------|
| `reply.arivusystems.com` | MX | `10 arivu-parser-smtp`’s reserved public IP, or a hostname that resolves to it |

The address in `routingAddress` is `*@reply.arivusystems.com` ([CRM_PROVISIONING_API.md](./CRM_PROVISIONING_API.md)). No public A record is required for the parser HTTP API. Operators reach port 3000 on `10.0.1.30` from the API and Worker only.

Do not create a public record for AMDS.

## 5. Point the CRM at both services

Edit the API and Worker Vault secrets from [OCI_VM_DEPLOYMENT.md](./OCI_VM_DEPLOYMENT.md) section 8. Set the same three lines on both:

```bash
AMDS_BASE_URL=http://10.0.1.20:8080
AMDS_API_KEY=<same value as AMDS AMDS_API_KEY>
AMDS_WEBHOOK_SECRET=<same value as AMDS WEBHOOK_SIGNING_SECRET>
```

`AMDS_BASE_URL` has no `/v1` suffix. The CRM client adds the path. Use `https://10.0.1.20:8080` only after AMDS presents a certificate the API trusts. A private HTTP URL is acceptable on first boot because `nsg-amds` allows 8080 only from the API and Worker.

Restart the API and Worker, or replace the pool instances if those processes read env only at boot. Cloud-init does not re-run on reboot. If the Vault secret is fetched only by cloud-init, you must put the new values in the secret and replace the instance, or write `/etc/arivu/api.env` and `/etc/arivu/worker.env` on the current VMs and restart the units.

Parser URL is not an env default you should rely on. In the CRM, open **Control Plane → Inbound Parser** (`/control/inbound-parser`) and set:

| Field | Value |
|-------|--------|
| Parser API base URL | `http://10.0.1.30:3000` |
| CRM public API base URL | `https://api.arivusystems.com` |
| Parser API key | same as parser `CRM_API_KEY` |
| Webhook HMAC secret | same as parser `CRM_WEBHOOK_SECRET` |

Enable the integration and run **Test parser connection**.

Env fallbacks, only if that screen is empty:

```bash
PARSER_API_BASE_URL=http://10.0.1.30:3000
CRM_PUBLIC_API_BASE_URL=https://api.arivusystems.com
PARSER_CRM_API_KEY=<same as parser CRM_API_KEY>
ARIVU_WEBHOOK_SECRET=<same as parser CRM_WEBHOOK_SECRET>
INBOUND_PARSER_ENABLED=true
```

Tenants never see these hostnames or keys. They see `routingAddress` on each mailbox.

## 6. Smoke tests

Run in this order. Stop at the first failure.

| Check | Pass |
|-------|------|
| AMDS from the API VM | `curl` to `http://10.0.1.20:8080` health returns success. |
| AMDS from the internet | The reserved public IP of the parser is irrelevant here. `arivu-amds` has no public IP. Port 8080 is not reachable from outside the VCN. |
| AMDS send | One product email sent through AMDS. CRM stores `amds_message_id`. |
| AMDS webhook | A signed `message.delivered` (or the event that send produces) is accepted at `POST /api/internal/webhooks/amds`. `AMDS_WEBHOOK_SECRET` matches `WEBHOOK_SIGNING_SECRET`. |
| Parser from the API VM | `curl` to `http://10.0.1.30:3000` health returns success. |
| Parser from the internet | TCP 3000 to the reserved public IP fails. TCP 25 connects. |
| Control Plane | **Test parser connection** passes. |
| Provision | Create one mailbox. The response `routingAddress` is on `reply.arivusystems.com`. |
| Inbound | Forward one message to that address. `GET https://api.arivusystems.com/api/webhooks/arivu/inbound-email/health` is already green from the CRM runbook. The POST arrives, and the Worker inbound consumer logs the job. |

CRM-side checks already listed in [OCI_VM_DEPLOYMENT.md](./OCI_VM_DEPLOYMENT.md) section 13 stay in that runbook. This section is the extra proof that the two mail VMs are the systems those checks talk to.

## What this plan does not do

- It does not put AMDS or the parser in an instance pool, and it does not autoscale them.
- It does not open the parser provisioning API or the AMDS `/v1` API to the internet.
- It does not move the Vue app, the CRM API, or the CRM Worker.
- It does not share `arivu-mongo`, `arivu-redis`, or the `arivu-production` object bucket.

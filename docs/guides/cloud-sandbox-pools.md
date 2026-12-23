# Runners on E2B or SPACE

A Kiro Crew Server can start a sandbox for each chat that needs a runner and stop it
when the chat ends. The sandboxes come from [E2B](https://e2b.dev), a hosted service,
or from [SPACE](https://github.com/perplexityai/SPACE), which you run yourself and
which answers E2B's API. How it works inside is in
[kirocrew-server: Cloud sandbox pools](../system-specs/modules/kirocrew-server.md#cloud-sandbox-pools-poolscloud_sandboxes-poolscloud_runners-poolscloud_e2b-poolssuspend-poolsapi_cloud-poolsstore_cloud).

What has been tried:

| | Status |
|---|---|
| SPACE on one Linux machine (Kind), at commit `b1dc9a47c` | Chats ran on it, with the [template that worked](#a-template-that-worked-on-space) |
| Hosted E2B | Not tried |
| The template files the portal gives you | Not yet built on E2B or SPACE |

## Before you start

**The sandboxes must reach the server.** A runner in a sandbox calls the server at
the `public_url` in `server.json`, and the server answers `421` to any other host
name. `http://127.0.0.1:…` works only on the server's own machine, so set
`public_url` to an address the sandboxes can open, then restart the server.

## E2B

1. Copy an API key from your E2B dashboard.
2. In the portal, open **Runners**, choose **Add pool**, name it and pick
   **E2B compatible**. Leave **API address** empty.
3. Paste the key.
4. Open **Build a template**, choose **Download all**, unpack the files into a folder and
   run the command shown there with your key in place of `...`. Put the template's name,
   `kirocrew-runner`, in **Template**.
5. Set **Most sandboxes at once** and choose **Create pool**. The window then says whether
   E2B answered.

If the build fails on the base image, start from Debian, as the
[template that worked](#a-template-that-worked-on-space) on SPACE does.

## SPACE

### 1. Run SPACE

Follow [SPACE's installation guide](https://space.docs.perplexity.ai/guide/installation.html).
The one-machine setup needs x86_64 Linux with `/dev/kvm`, loop devices, btrfs and
privileged Docker. Its scripts are in SPACE's `infra/space/kind/scripts`:

```bash
export SPACE_KIND_CLUSTER=space-local SPACE_KIND_IMAGE_BUILDER=docker
./install-prereqs.sh
./install-fc-vendor.sh
./up.sh
```

### 2. Give it a name

SPACE tells requests apart by host name and answers only the names it is given. Add
yours to `ecwHosts` in `values.yaml` of both charts, `space-api-local` and
`space-data-plane-local` (under `infra/space/kind/charts`), then run `up.sh` again:

```yaml
ecwHosts:
  - {"apiHost": "api.space.localtest.me", "host": "space.localtest.me"}
```

`localtest.me` and every name under it resolve to `127.0.0.1`, which suits a SPACE on
the server's own machine. Anywhere else, use names of your own over `https`.

### 3. Make a key

From the SPACE checkout. The key is printed once:

```bash
scripts/seed-api-key.sh --bootstrap-org ecw-local --bootstrap-org-name "Local ECW" \
  --bootstrap-user ecw-local@example.test --name kirocrew \
  --execute --context kind-space-local --namespace space
```

### 4. Add the pool

In the portal, open **Runners**, choose **Add pool**, name it and pick
**E2B compatible**. With SPACE's default ports on the server's own machine:

| Field | Value |
|---|---|
| API address | `http://api.space.localtest.me:8080` |
| Sandbox domain (shown once an address is typed) | `space.localtest.me:8090` |
| Connect to | `127.0.0.1` |
| API key | the key from step 3 |
| Template | `kirocrew-runner`, the name the build below gives it |

Plain `http` is accepted only with **Connect to** set to this machine. For a SPACE
elsewhere, give its `https` address and leave **Connect to** empty.

**Build a template** in the same window gives the files and the command, with your
addresses filled in.

### A template that worked on SPACE

The portal's files start from the Kiro Crew image. The template chats have run on was
built from Debian instead, with 2 CPUs and 2048 MB, and held:

- `python:3.12-slim-bookworm`, with `git`, `curl` and `procps`
- Node 22.12.0
- `npm install -g @agentclientprotocol/claude-agent-acp@0.115.0`
- the Kiro Crew wheel, installed with `pip`
- Claude's native program. `npm` left out its package,
  `@anthropic-ai/claude-agent-sdk-linux-x64`, so it was unpacked from the npm archive at
  the SDK's own version and linked as `/usr/local/bin/claude`

To build one, replace `e2b.Dockerfile` with your own and run the same
`build_template.py`. It took about three minutes.

## Use the pool

Turn on **Let everyone pick it in "Run this chat on"** when you add the pool, and it
appears there under the pool's name. That makes a compute group holding this pool,
which you can change under **Runners**.

## When something fails

| What you see | What to do |
|---|---|
| The provider refused the API key | Choose **Change settings** and paste the key again. On SPACE, make a new one with step 3. |
| Any other error listing sandboxes on SPACE | Check that the API address's host name is in `ecwHosts` in both charts. |
| Sandboxes start and stop within five minutes, and no runner appears | The sandboxes cannot reach `public_url`, or call it by another name. |
| `the template has no kirocrew command` | Build the template with Kiro Crew installed and `kirocrew` on its `PATH`. |
| `Claude native binary not found for linux-x64` | Add Claude's native program to the template, as above. |
| Nothing starts | Set **Most sandboxes at once** above 0 and turn on **Start sandboxes on demand**. |

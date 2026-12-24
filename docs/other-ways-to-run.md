# Other ways to run Cubex

The [one-line installer](../README.md#install) is the easiest way. Everything in the README and [Using Cubex](guide.md) also applies to these, apart from where settings and data live and how you reset the password.

These builds record their version when the image is built, as the installer does: a build from a release tag shows that release in **Settings → Account → Version**, which says when a newer one is out and puts a dot on Settings; a build from another commit shows `main` and its commit. It is read from the repository's git history; with none (a downloaded archive), set `CUBEX_VERSION` (for example `CUBEX_VERSION=v0.8.44 docker compose build`), or the version isn't recorded. On Coolify, if Settings shows no version, set **Source commit availability** to **Available during build** (Advanced → Build) and deploy again: the commit is then recorded.

## Coolify

If you run [Coolify](https://coolify.io), it can host Cubex with nothing installed on the server by hand:

1. In a project, add a new resource: **Public Repository**, paste this repository's URL, choose the **Docker Compose** build pack, then **Deploy**.
2. When the deploy finishes, open the **Environment Variables** tab and copy `SERVICE_PASSWORD_CUBEX`. That's your password. Coolify generated it before the app went live, so nobody can claim your install before you do.
3. Open the address Coolify gave the app and sign in. You can change the password in **Settings**.

To use your own domain, enter it in the `cubex` service's domain field as `https://cubex.example.com:3002`. The `:3002` only tells Coolify which container port to send traffic to; people still visit `https://cubex.example.com`. The address Coolify generates uses plain HTTP unless your server has a wildcard domain, so set a real domain before you put real data in. Coolify handles HTTPS for you.

The first build needs about 1.5 GB of free memory; on a small server, add swap or use a Coolify build server. Your data lives in the `cubex-data` volume (**Persistent Storage**), which redeploys keep. Settings are under **Environment Variables**: the ones listed in `docker-compose.yaml` are already there, and Coolify passes nothing else to the app. To reset the password, run `npm run reset-password` in the app's **Terminal** tab.

## Docker

```bash
git clone https://github.com/gurmohitghuman/cubex.git && cd cubex
docker compose up -d
```

Open http://localhost:3002 and choose a password. Settings go under `environment:` in `docker-compose.yaml`, your data lives in the `cubex-data` volume, and `docker compose exec cubex npm run reset-password` resets the password. On a server, see [Docker instead of the installer](self-hosting.md#docker-instead-of-the-installer).

Only the computer that runs it can open Cubex. To open it from other devices on your network, set a password and the address first, in a `.env` file in the same folder:

```bash
echo "SERVICE_PASSWORD_CUBEX=$(openssl rand -base64 18)" >> .env
echo "CUBEX_HOST=0.0.0.0" >> .env
docker compose up -d
```

`cat .env` shows the password, which counts only on a new install: one that already has a password keeps it. On Windows, write the two lines into `.env` with a text editor instead, with a password of your own: at least 8 letters and numbers, since `$` and `#` mean something else in that file. `0.0.0.0` means every address this computer has, over plain HTTP, and ports Docker publishes skip the `ufw` firewall. On a server that the internet can reach, keep the default and put HTTPS in front.

## From source

Needs Node.js 24.7 or newer.

```bash
git clone https://github.com/gurmohitghuman/cubex.git && cd cubex
npm install
npm run build
NODE_ENV=production npm start
```

On Windows, in PowerShell, the last line is `$env:NODE_ENV='production'; npm start`. That setting lasts until you close the window, so run `npm install` or `npm run dev` in a new one (with it set, npm skips the build tools).

Open http://localhost:3002. Settings go in `server/.env` (copy [server/.env.example](../server/.env.example)), your data lives in `server/data/`, and `npm run reset-password` resets the password. Unless you set `HOST`, Cubex listens on every network interface here.

On Windows, keep the `cubex` folder (or `DB_PATH`) inside your own user folder, such as `C:\Users\<you>\`. On macOS and Linux Cubex makes its data folder and secret files readable by you alone; Windows ignores those file modes, and your user folder is what keeps them private there.

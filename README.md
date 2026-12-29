# Pocket Bridge

Sync notes and attachments between devices through an HTTPS server you control. Pocket Bridge encrypts paths and contents on the device, pairs a second device with a single-use code and keeps a separate copy when edits conflict.

[中文说明和部署教程](README.zh-CN.md) · [Download 0.2.0](https://github.com/sadochakoo/netnote/releases/tag/0.2.0) · [Report a problem](https://github.com/sadochakoo/netnote/issues)

Version 0.2.0 is for one person and one small vault per server instance. The interface is in Chinese. The initial client was tried on Windows and iPad. The pairing experience was inspired by [Shouji Diannao](https://www.obsidianstats.com/plugins/shoujidiannao-absyw). Pocket Bridge uses its own protocol.

**Back up your vault first.** Sync includes deletions, with safeguards for images. Try two disposable vaults before using your notes, and turn off other sync tools for this vault.

## Upgrade from 0.1.0

1. Back up each vault and its plugin settings. Pause sync on **all devices**. Stop the service and back up the database volume, token and server code. Replace only `server.mjs` in the existing Compose project, then run `docker compose up -d --force-recreate bridge`. Keep the same project name, volume and token. The proxy must forward `X-Bridge-Version` and `X-Bridge-Upgrade` and allow `POST /list`.
2. Update the plugin on each device, including iPad. If no community update appears, disable Pocket Bridge and replace only [main.js](https://github.com/sadochakoo/netnote/releases/download/0.2.0/main.js) and [manifest.json](https://github.com/sadochakoo/netnote/releases/download/0.2.0/manifest.json) in `.obsidian/plugins/pocket-bridge/`. Reload the plugin. **Keep each device's own `data.json`**. Do not initialize or pair again.
3. Run **立即同步** on each device. Compatibility mode allows 0.1.0 clients to keep syncing. Incremental scanning and the NotePix checker work without a format change.
4. **Optional, vault-wide change.** Only after every device runs 0.2.0, supports gzip and has synced successfully, select **启用压缩和附件去重** and then **确认开启** on one device. Other devices detect the change at the next sync. After that, 0.1.0 clients receive HTTP 426. Do not downgrade the server or clients. Existing keys and history stay intact.

## Scanning, storage and images

- Each sync lists server revisions and local paths. In the same session, verified files with unchanged size, timestamp and remote revision and no change events can skip a content read. The first sync and roughly every ten minutes perform a full check. Use **完整扫描并同步** if an external editor preserved timestamps and bypassed change events.
- With optimization enabled, text of at least 512 bytes uses gzip before encryption only if the result including its header saves at least 10%. Decompression is bounded by the 16 MiB file limit.
- Identical non-text attachments of at least 256 bytes can use smaller encrypted references to immutable revisions. The client verifies the size and digest when rebuilding the file. Each path remains independent. **Do not prune history**. Enabling optimization neither rewrites existing files nor reclaims disk space.
- A remote deletion does not remove an existing local image. If at least five local images go missing together, the client holds back their deletions. Check your backups and other sync tools before proceeding.
- **检查 NotePix 图片引用** checks Markdown and Obsidian embeds for private v2 and legacy links, GitHub/CDN links and unresolved local images. It may count code samples. It does not contact the image host, change links or remove files.

## Host a server

You need a Linux host with Docker Compose v2, OpenSSL, a dedicated hostname pointing to the host and an HTTPS reverse proxy. Download the [source archive](https://github.com/sadochakoo/netnote/archive/refs/tags/0.2.0.zip), extract it and run these commands from the project root. Keep the same token on subsequent starts.

```sh
umask 077
test -e .env || printf 'TOKEN=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up -d
docker compose logs bridge
```

The service uses Node.js 24 and stores SQLite data in the Compose volume `vault`. Keep port 8787 on loopback. Add a site to your host's Caddyfile, substituting your own hostname, then validate and reload Caddy.

```caddy
sync.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

Allow HTTPS and any ports needed for certificate validation. Avoid logging request URLs, headers and bodies. Check that an unauthenticated request returns 401.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://sync.example.org/list
```

Use a separate hostname, token and database for each vault. Only one process should write to each database. With multiple instances, assign distinct Compose project names and loopback ports.

## Install and pair

1. Install and enable Pocket Bridge in **Community plugins** when listed. For manual installation, download `main.js` and `manifest.json` from the same GitHub release into `.obsidian/plugins/pocket-bridge/` in your vault. Restart Obsidian and enable the plugin.
2. On the first device enter the server origin, such as `https://sync.example.org`, without a path. Under **首台设备** paste the value after `TOKEN=` from the server's private `.env` and select **初始化**. If the connection breaks, select **重试** on this device to reuse the original key.
3. Select **立即同步** to sync the first vault. Avoid editing while it runs. On the second device install the plugin in an empty vault. For a manual iPad installation, transfer an empty, unconfigured vault including the hidden plugin folder. Never copy a configured device's `data.json` into a new vault.
4. On the first device select **邀请设备 → 生成**. Enter the same server origin on the second device and paste the 32-character code under **其他设备 → 加入**. The code expires after five minutes and works once. Keep it private.
5. Run **立即同步** on the second device and compare both vaults. Optionally enable **前台自动同步** on each device. It checks after about 1.8 seconds of edit inactivity and every 15 seconds in the foreground. Sync before putting a mobile device to sleep.

## What syncs

- Files returned by the vault API up to 16 MiB each. Hidden paths, settings, empty directories and some Windows-incompatible filenames are skipped. Avoid names differing only by case.
- NotePix links are preserved as text. Private images require NotePix and the appropriate repository access on each device. Pocket Bridge does not upload to GitHub or copy NotePix credentials.
- A remote edit takes the original path when both devices make changes. Different local content is saved as a conflict copy for the next sync. A deletion conflicting with an edit preserves the edited content, possibly in a copy. A rename is an addition and a deletion.
- If at least five files and at least half the tracked paths disappear locally, sync pauses. Check for misplaced files and restore from backup before retrying in smaller batches. HTTP 409 means a competing write won. Sync again. HTTP 403 may indicate a different vault key. Pair from an existing device.

## Privacy and recovery

The plugin contacts only the server you configure, for initialization, pairing and sync. There is no developer account, subscription, advertising or telemetry. Hosting may cost money. The client does not access files outside the vault.

The client uses Web Crypto AES-GCM to protect paths and contents. A random invitation code encrypts the vault key and server token for the joining device. The server sees stable path identifiers, request timing, sizes and version history. Your reverse proxy may also see IP addresses. The server stores encrypted history indefinitely, including older versions of deleted files.

**Protect the local settings file.** It contains the key, token and paths in plaintext. Store an encrypted offline copy and keep a separate backup of your notes. Without the vault key the server cannot recover your files. Devices share credentials. To revoke a compromised device, migrate to a new instance with new credentials.

Monitor disk usage. Pause clients and stop the service before backing up the whole volume and `.env`. Test restores with the matching client key in isolation. There is no version restore UI or automatic history pruning. Avoid concurrent edits during the first sync. Neither component has been independently audited.

## Development and releases

`main.js` is the complete client source. No bundler or dependency installation is needed. With Node.js 24 or newer run `node test.cjs` and `node smoke.mjs`. The tests use synthetic files and in-memory databases. The HTTP test also opens a temporary loopback port.

For a release, update `manifest.json` and `versions.json` on the default branch. Push a numeric version tag matching the manifest exactly, for example `0.2.0`. The release workflow checks the version, runs both tests and publishes the client files from that tag. The self-hosted server is upgraded separately.

## License

Copyright © 2026 sadochakoo. Distributed without warranty under the following licenses.

- The client (`main.js`, `manifest.json`, `versions.json`), integration tests, documentation and release tooling use [GPL-3.0-only](LICENSE).
- The server (`server.mjs`), its deployment configuration (`compose.yaml`) and HTTP test (`smoke.mjs`) use [AGPL-3.0-only](LICENSE-AGPL).

[Corresponding source for 0.2.0](https://github.com/sadochakoo/netnote/tree/0.2.0). Do not include a vault, credentials, pairing codes or private server configuration in a bug report.

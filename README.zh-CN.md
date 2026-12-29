# Pocket Bridge

[English](README.md) · 0.1.0 · 设置界面使用中文

在电脑与移动设备之间同步一个人的一个 Obsidian 笔记库。配对体验参考 [Shouji Diannao](https://www.obsidianstats.com/plugins/shoujidiannao-absyw)，协议独立。首版已在 Windows 和 iPad 上试用。首次使用请先备份，在两个独立测试库验证，避免对同一库启用多套同步工具。删除也会同步。

插件仅在配对和同步时向你配置的服务器发送请求。路径和内容在本机加密。插件无需注册、订阅或付款，不含广告或遥测，不读取库外文件。自建服务器可能产生费用。插件和服务端均未经过独立安全审计。

## 在 Linux 主机部署

需要 Docker Compose v2、OpenSSL、独立子域名和反向代理。将域名解析到服务器。下载 [0.1.0 源码](https://github.com/sadochakoo/netnote/archive/refs/tags/0.1.0.zip) 并解压。在项目根目录首次运行以下命令。已有 .env 时不要重建令牌。不要将 .env 发给他人或提交到 Git。

```sh
umask 077
test -e .env || printf 'TOKEN=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up -d
docker compose logs bridge
```

用主机上的 Caddy 代理到仅本机监听的服务。在已有 Caddyfile 添加以下站点，替换域名并重新加载。只开放必要的 HTTPS 和证书验证端口。不要向公网映射 8787。避免在代理日志中记录配对请求路径、请求头或内容。

```
sync.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

未带令牌访问 https://sync.example.org/list 应返回 401。每个笔记库独立部署一套数据库、域名和令牌。不要让多个实例写同一个数据库。

## 安装与配对

1. 备份原库。测试库关闭其他同步工具。在第三方插件中搜索并启用 Pocket Bridge。若尚未上架，请从 [GitHub Release](https://github.com/sadochakoo/netnote/releases/tag/0.1.0) 下载 main.js 和 manifest.json，放入库内 .obsidian/plugins/pocket-bridge/，重启 Obsidian 并启用插件。
2. iPad 可将 PC 上只装好插件、尚未配置的空测试库整个打包传输，确保包含隐藏的 .obsidian 文件夹。在“文件”中解压到“我的 iPad”下 Obsidian 的库目录，检查目录层级，再从 Obsidian 打开并启用插件。不要传输已配置设备的 data.json 作为新设备配置。
3. PC 填写 HTTPS 根地址，将 .env 中 TOKEN 等号后的值填入首台设备，初始化。若中途断网，请恢复网络后点击重试，保留原密钥。先手动同步，再生成配对码。iPad 填相同地址并粘贴 32 位配对码，5 分钟内仅可使用一次。403 通常表示已有其他密钥，使用原设备配对。请勿分享配对码。
4. iPad 手动同步，核对文件后两端开启前台自动同步。编辑事件延迟约 1.8 秒，前台每 15 秒轮询。iPad 休眠前请手动同步，切换到前台会重新检查。没有后台常驻或实时推送。

## 边界和恢复

- 同步 Vault.getFiles() 可见的普通文件，单文件上限 16 MiB。隐藏路径、配置、空目录及不兼容 Windows 的名称会跳过。避免仅大小写不同的文件名。NotePix 链接原样保留，图片访问仍依赖原图床。自行在各端设置 NotePix。
- 比较本地内容摘要和上次服务器版本。并发写入返回 409，下一轮重试。双端改动时云端版本进入原路径，本地不同内容另存冲突副本，下轮上传。删除与修改冲突保留修改内容。重命名按新增和删除处理。首次遇到已删除的同名笔记也会保存本地副本。大量本地缺失（至少 5 项且占历史路径一半以上）暂停同步，先核对并还原缺失文件，再分批操作。
- 客户端使用 Web Crypto AES-GCM 加密路径及内容，随机配对码加密传递库密钥和令牌。服务端可见稳定路径标识、大小、版本及请求时间。设备 data.json 含明文密钥、令牌和路径，离线安全备份，禁止提交。丢失所有设备密钥无法解密。共享令牌不支持单设备吊销。密钥泄露应迁移新实例。
- SQLite 保存全部密文历史，暂无自动清理或单版本恢复界面。监控磁盘，定期停服备份 vault 卷和 .env，另行备份笔记原文。恢复时先在隔离环境使用匹配的设备密钥验证。不要直接用旧快照覆盖在线库。
- 每轮扫描全库并读取文件计算摘要，适合小型笔记库。首次同步期间避免编辑，写入前检查无法覆盖所有并发编辑窗口。服务端与插件未经过独立安全审计。

## 验证与发布

Node.js 24 或更新版本运行 `node test.cjs`。测试在内存 SQLite 上调用真实请求处理器，模拟 Obsidian Vault 和网络层。真机验收依次检查首次配对、中文路径、NotePix、附件、双向编辑、离线冲突、移动、回收站、断网恢复、iPad 前后台切换和服务重启。发布时以 manifest 版本号作为标签，附上 main.js 和 manifest.json。


在支持本机回环连接的环境中还可运行 `node smoke.mjs` 测试真实 HTTP 请求、并发提交和二进制回读。脚本只使用临时端口和内存数据库。

## 许可

Copyright © 2026 sadochakoo。客户端和清单使用 [GPL-3.0-only](LICENSE)，服务端 `server.mjs`、`compose.yaml` 和 `smoke.mjs` 使用 [AGPL-3.0-only](LICENSE-AGPL)。完整的文件范围见 [英文说明](README.md#license)。

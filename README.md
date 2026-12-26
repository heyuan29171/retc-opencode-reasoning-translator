# RETC · OpenCode 桌面翻译

RETC 把 OpenCode 在会话中提供的英文思考段翻译成简体中文。译文放在侧栏，插件不会把译文追加到会话。模型没有提供可见的 `reasoning` 文本时，面板会等待下一段。

## 选择版本

| 桌面客户端 | 适用版本 |
| --- | --- |
| OpenCode Desktop 2.6.7，Rune 界面 | 本版 v0.4.0，使用 `gui/plugin.toml`，契约 1.22 |
| OpenCode Desktop 2.3.0，旧 Electron 界面 | [v0.3.0](https://github.com/heyuan29171/retc-opencode-reasoning-translator/releases/tag/v0.3.0)，旧版构建说明见该标签 |
| 终端 | [RETC TUI](https://github.com/heyuan29171/retc-opencode-tui-translator) |

OpenCode 已更换桌面插件接口，Rune 无法加载旧版的 `.cjs`。详见[官方 GUI 文档](https://opencode.ai/docs/build/plugins/gui/)。其他桌面版本请先核对插件契约。

## 安装

1. 从 [Releases](https://github.com/heyuan29171/retc-opencode-reasoning-translator/releases) 下载 `retc-gui.zip`，解压到固定目录。目录中应有 `package.json`、`src` 和 `gui`。
2. 打开 `~/.config/opencode/opencode.json`，在现有 `plugins` 数组中加上解压目录的绝对路径。Windows 路径可以用正斜杠。若已有旧版路径，请替换它，避免同时加载两份。
3. 完全退出并重新启动 OpenCode Desktop。确认插件来源后，允许 RETC 调用服务端插件接口。实际申请的权限是 `server-rpc`。
4. 进入会话，在命令面板中选择「RETC · 思考译文」，也可输入 `/retc`。若侧栏未显示，请在「设置 → 扩展 → 插件」确认 RETC 已启用，并切回本地服务器。

配置示例

```json
{
  "plugins": ["D:/tools/retc-gui"]
}
```

## 翻译与隐私

- 第一次使用默认手动翻译。先进入「设置」选定有权处理本项目资料的模型，再点「译最新」。重复翻译相同段落时，缓存命中不会再发送请求，也不会重复追加译文。
- 使用「保存并开启自动翻译」后，插件会自动处理本地服务随后收到的各会话思考段。关闭侧栏不会关闭自动翻译。要恢复手动选择，请在「设置」中关闭自动翻译。开启时不会重放此前的会话。
- 「停止」会取消当前段落的请求和备用尝试。已经发出的内容无法撤回。自动模式下，下一段仍会正常翻译。
- 原文和自填术语会发给所选模型。原文可能包含项目细节或个人资料，服务商也可能计费。敏感项目请先核对服务商的处理范围和费用。
- 每个会话在本地插件存储中最多保留 50 条译文。会话删除事件到达时，插件会清理对应记录。内存缓存最多保留 64 条，按会话、模型、备用设置和术语隔离，重启后清空。

## 模型与排错

默认模型为 `zhipuai/glm-5.3-flash`。选择智谱时，插件从 `ZHIPUAI_API_KEY` 或本机 OpenCode 的 `auth.json` 读取凭据，直接调用智谱。备用模型用英文逗号分隔，清空列表后不再尝试其他模型。其他服务商走 OpenCode 的 `experimental.generate.text`。

若服务商返回限流错误，智谱接口会等待 800 毫秒后再试一次。错误码 1113 表示缺少可用资源包。没有可用译文时，请核对模型和额度。侧栏显示实际模型、请求次数和耗时，服务商返回用量时才显示 Token 数。

## 开发与验证

使用 Node.js 22.13 或更高版本。在仓库目录中运行 `npm ci --ignore-scripts` 和 `npm run build`。测试使用虚构会话、模拟接口，覆盖手动与自动切换、跨会话隔离、旧响应丢弃、停止、尾帧、术语和回退。Rune 直接读取 TypeScript，无需打包前端。仓库中的旧 SolidJS 界面只供对照，发行包不含这些文件。

Windows 上用 2.6.7 的官方桌面程序验证了面板和命令注册，用同版服务端验证了插件清单、设置、模型、历史、快照、停止和空会话翻译接口。未使用真实密钥或付费模型。

## License

MIT

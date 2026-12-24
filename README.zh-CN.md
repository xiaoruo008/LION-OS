![LION OS](media/banner.png)

<p align="center">
  <a href="https://xiaoruo008.github.io/LION-OS/zh.html"><b>产品导览</b></a> · <a href="QUICKSTART.md">快速开始</a> · <a href="ARCHITECTURE.md">架构</a> · <a href="https://github.com/xiaoruo008/LION-OS/discussions">社区讨论</a> · <a href="SPONSORS.md">赞助合作</a>
</p>

# LION OS

**面向跨境电商的开源 AI 员工系统。** · [English](README.md)

一个人，一支 AI 电商团队。

> **Windows 源码预览** · 中文界面 · 本地商品草稿 · Apache-2.0

[30 秒演示](https://xiaoruo008.github.io/LION-OS/media/demo-30.mp4) · [60 秒完整流程](https://xiaoruo008.github.io/LION-OS/media/demo-60.mp4) · [实际结果](media/result.png)

![真实窗口节选](media/workflow.gif)

供应商发来一批商品图，里面混有重复文件。输入一句话整理目录，检查重复项，修改中英文标题，重启后继续处理草稿。

演示为真实中文界面剪辑，英文字幕，无配音。测试程序自动选择原创 LION 图形目录并输入示例标题。积分为测试身份显示值。

## 使用价值

保留原图，标出待复核项。仅在项目、商品编号和主图一致时复用纠正。

## 快速启动

Windows x64，Node 22.23.x，Python 3.12。准备 Git 并激活 Python 虚拟环境后执行。

```powershell
git clone https://github.com/xiaoruo008/LION-OS.git
cd LION-OS
python -m pip install -r requirements.txt
npm ci
npm run build
npm test
npm start
```

输入 **整理商品图片，去重并生成本地草稿**，选择专用图片目录。 [入门](QUICKSTART.md) · [安装](INSTALLATION.md)

## 功能实测

| 任务 | 证据 |
|---|---|
| 图片整理 | 读取 4 张，重复 1 张，保存并重开 1 份草稿，仍待人工复核。 |
| 分镜与剪辑 | 包含实现，当前版本完整导出未验证。 |
| 视觉与自动化 | 可选接入，未运行外部智能体或付费任务。 |

## 技术架构

![系统架构](media/architecture.png)

[架构](ARCHITECTURE.md) · [工作流](WORKFLOWS.md) · [记忆](MEMORY.md) · [视觉](VISION.md)

## 智能体分工

<img align="right" src="media/agents.gif" width="140" alt="智能体分工概念动图">

客户端核对范围，Worker 读取文件。配置完整时，Pi 可提供工具结果，Hermes 可给出复核意见。操作者决定是否采用。

[智能体](AGENTS.md) · [桌面操作](COMPUTER_USE.md) · [扩展](PLUGIN_DEVELOPMENT.md)

<br clear="right">

## 模型与硬件

整理流程使用 CPU 和 Pillow，无需 GPU 或 API Key。最低内存尚未测定。 [模型接入](MODEL_PROVIDERS.md)

## 能力边界

中文界面，测试身份，本地草稿。生产鉴权、自动上架和二进制升级尚未验证。 [排障](TROUBLESHOOTING.md)

## 路线与社区

[路线图](ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [更新](CHANGELOG.md)

## 赞助专区

[支持测试、硬件或翻译](SPONSORS.md). 暂无已确认赞助商。

## 商业合作

可讨论有人监督的试点、系统接入或培训。暂无托管服务或服务等级承诺。 [合作方式](SPONSORS.md)

## 许可证

[Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [依赖清单](THIRD_PARTY.md). 查看[实测范围](AUDIT.md)与[社区指南](COMMUNITY.md)。

## Clone 里包含什么

仓库包含 LION 源码、测试、文档、`third_party/hermes-agent` 下的 Hermes Agent 源码，以及已验证的本地图片整理流程。它不包含便携二进制、模型权重、Electron、Python、FFmpeg、Whisper、ComfyUI 或 CUDA 整包。可用 `distribution/install-windows.ps1` 下载已经核验的 Qwen 与 llama.cpp 组件。把它当作完整本地部署前，请先阅读 `DISTRIBUTION_AUDIT.md` 与 `OPEN_SOURCE_RUNTIME_INVENTORY.md`。

> **建设开放的电商 AI 员工系统。** 为推动商品跨越语言和市场的人，提供本地优先的 AI 团队。

我们正在建设一个全球贡献者社区。未来的影响力来自真实用户、真实 Pull Request 和真实复现，而不是未经核验的数字。[查看合作邀请](SPONSORS.md)。

[能力审计](CAPABILITY_AUDIT.zh-CN.md) 说明 VLM、模型路由、记忆和媒体链路，并列出已经验证的边界。


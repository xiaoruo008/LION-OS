![LION OS](media/banner.png)

<p align="center">
  <a href="https://xiaoruo008.github.io/LION-OS/"><b>产品演示</b></a> ·
  <a href="QUICKSTART.md"><b>快速开始</b></a> ·
  <a href="ARCHITECTURE.md"><b>系统架构</b></a> ·
  <a href="VISION.md"><b>长期愿景</b></a> ·
  <a href="https://github.com/xiaoruo008/LION-OS/discussions"><b>社区讨论</b></a> ·
  <a href="README.md">English</a>
</p>

**[体验商品防串价](docs/price-lab.html)** · 下载原始 HTML，双击即可离线运行。透明杯缺价留空，深蓝杯保留 69 元，赠品保留 0 元。仅演示指定商品卡格式。

# LION OS

## 面向 AI 员工的开源操作系统

**一个操作者，一整支 AI 电商团队。**

我们不是在开发另一个聊天助手，而是在建设一个开放系统，让 AI 员工能够思考、协作、执行真实工作、从人类经验中学习，并持续积累可复用的商业智能。

LION OS 从跨境电商开始，因为这里的工作复杂、结果可衡量。选品研究、本地化、创意生产、店铺运营、营销、客服和经营分析彼此相连。长期目标是建设一个在人工控制下，能够承担完整业务工作的通用 AI 员工操作系统。

> 愿景很大，当前版本保持诚实。任何路线图能力都不等于已经交付，请先阅读能力审计。

[30 秒演示](https://xiaoruo008.github.io/LION-OS/media/demo-30.mp4) · [60 秒演示](https://xiaoruo008.github.io/LION-OS/media/demo-60.mp4) · [社区讨论](https://github.com/xiaoruo008/LION-OS/discussions)

![真实桌面工作流](media/workflow.gif)

## 我们正在建设什么

LION OS 不是一个聊天窗口，而是一家可以被调度的 AI 公司。人类定义目标并审批重要决策。系统拆解工作、分配专业岗位、调用工具、记录证据、验证产物，并把经过批准的经验保存下来供后续任务使用。

### 9 个部门、26 个专业岗位

| 部门 | 岗位 |
| --- | --- |
| 战略与经营 | CEO 战略分析师、经营分析师、项目经理 |
| 市场与情报 | 市场研究员、竞品分析师、趋势研究员 |
| 商品与供应链 | 选品专家、商品分析师、供应链专员 |
| 创意与视觉 | 创意总监、平面设计师、商品视觉设计师 |
| 视频与制作 | 视频导演、视频剪辑师、广告制作师 |
| 店铺与运营 | 店铺运营、Listing 专家、SEO/GEO 专家 |
| 流量与营销 | 社媒运营、广告投手、达人合作专员 |
| 销售与客户 | 销售专员、CRM 专员、客服专员 |
| 数据与赋能 | 数据分析师、财务分析师、培训与知识管理专员 |

这些是开放的岗位定义与协作目标，不是 26 个互相孤立的聊天机器人。社区可以为每个岗位贡献 Skills、权限、工具、评测集和工作流。

## LION LOOP

```mermaid
flowchart LR
  A[人类目标] --> B[商业理解]
  B --> C[26 个专业岗位]
  C --> D[智能调度]
  D --> E[专业执行]
  E --> F[Verifier 与证据]
  F --> G[Works：真实交付物]
  G --> H[人工审批与纠正]
  H --> I[学习系统]
  I --> B
  G --> J[商业结果]
  J --> I
```

这个循环包含六个工程挑战。执行产生作品，调度决定谁来做、按什么顺序做，验证机制让不确定性保持可见，人工纠正形成有范围的经验，商业反馈告诉系统哪些工作真正有用，记忆让下一次任务更好，同时不混淆不同客户和项目的数据。

## 目标能力边界

长期范围包括商品与市场智能、图片生产、视频生产、店铺经营、社交营销、销售、客服和经营分析。系统目标覆盖商品识别、多语言 Listing、SEO/GEO、创意 brief、分镜、剪辑工作流、浏览器自动化、CRM 集成，以及在许可和硬件允许时使用本地模型运行时。

这些是产品目标，不代表今天已经全部完成。当前源码版本已经包含可验证的本地目录工作流、桌面服务、Worker 与工具边界、模型元数据、VLM Schema、便携脚本、测试和 Hermes 集成。完整视频导出、生产发布、Whisper、ComfyUI、CUDA 整包和外部供应商运营仍属于可选或未验证能力，请阅读 [CAPABILITY_AUDIT.zh-CN.md](CAPABILITY_AUDIT.zh-CN.md)。

## 当前可验证路径

```powershell
git clone https://github.com/xiaoruo008/LION-OS.git
cd LION-OS
python -m pip install -r requirements.txt
npm ci
npm run build
npm test
npm start
```

当前验证基线是 Windows x64、Node 22.23.x 和 Python 3.12。目录测试可以使用 CPU 与 Pillow。可选 Qwen GGUF 模型和 llama.cpp 由 `distribution/install-windows.ps1` 在接受上游许可后下载，并执行 SHA-256 校验。

## 为什么加入

这是一个新的软件类别，真正困难的问题都开放给社区：多智能体调度、可审计的 Computer Use、多模态证据、本地模型运行时、不会混淆客户数据的记忆系统、可编辑媒体生产、商业结果评估，以及开发工具、测试、安全和文档。

你可以贡献一个专业 Skill、岗位定义、模型适配器、Verifier、基准集、工作流夹具、界面或一处小型文档改进。请从 [COMMUNITY_RECRUITING.md](COMMUNITY_RECRUITING.md) 和 [CONTRIBUTING.md](CONTRIBUTING.md) 开始。

## 开源原则

LION 第一方架构、岗位定义、Skills 接口、调度、Memory、Verifier、Works、测试和文档，均以 Apache-2.0 开放建设。第三方软件保留各自许可证。API Key、OAuth 凭据、客户数据、私有订单和没有再分发权的资产不属于仓库内容。

这是源码发行版，不是 11 GB 的二进制镜像。请阅读 [OPEN_SOURCE_RUNTIME_INVENTORY.md](OPEN_SOURCE_RUNTIME_INVENTORY.md)、[NOTICE](NOTICE) 和 [THIRD_PARTY.md](THIRD_PARTY.md)。

## 路线图与社区

请阅读 [ROADMAP.md](ROADMAP.md)。路线图是方向和工程队列，不会把未验证能力写成已交付功能。社区讨论区欢迎架构、基准、跨境业务工作流和维护者提案。赞助与企业合作说明见 [SPONSORS.md](SPONSORS.md)。没有经过核实的赞助商、客户、收入数字或合作关系不会被公开宣称。

## 许可证

[Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [安全政策](SECURITY.md)

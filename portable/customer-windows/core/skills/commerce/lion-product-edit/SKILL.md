---
name: lion-product-edit
description: "根据获准商品事实和可学习的参考片结构制作有可编辑轨道的广告草稿，支持单镜退修。"
version: "0.1.0"
platforms: [windows]
metadata:
  hermes:
    tags: [LION, Commerce, Draft]
  lion: {"approval": "INTERNAL_REVIEW", "enabled": false, "published": false, "registeredInLion": false, "maxNewChargeCny": 0}
---

# 商品广告与精剪

内部验收，仅供已授权订单。本描述不授予执行权限。保持统一自然语言入口，沿用当前 Gateway、Verifier、Works 与项目业务状态。所有读写均由 LION 的现有授权检查放行。

## 操作

1. 绑定同一订单、SKU、商品事实修订和获准资产摘要。参考作品只学习卖点顺序和节奏，禁止剪入参考片及受限示范。
2. 先验证商品结构与使用方向。按预审结果组织独立的画面、配音、音乐和字幕轨。口播只沿用动效能力，不创建新的口播样片。
3. 在允许的宿主内保存，关闭后重开并核对轨道可编辑性。逐帧核查剪点、字幕和音画，记录改动范围、成片、源项目及回读。

## 适用市场

- CN 跨境团队
- US 英文站草稿

## 输入

- 同单已核准商品事实
- 参考结构分析
- 授权自有素材和时间线

## 输出

- 可编辑项目与分轨
- 审片版本
- 逐镜审核与退修记录

## 权限范围

- 项目内草稿写入
- 授权剪辑窗口
- 只用本单已授权资产

## 所需宿主

- LION OS
- Works
- FFmpeg
- 已授权剪辑宿主

## 模型与工具能力

- sceneDetection
- ASR
- visionReview
- timelineExport

## 人工决定

- 商品外观冲突
- 额外费用与外发
- 商业审片

## 成功条件

可编辑宿主项目、导出、Works 回读和退修差异同时满足验收。

## 失败恢复

从最近核实的时间线版本恢复。只换指定片段，未知提交先回查。宿主缺失时保留工程与缺项。

## 纠正样本

第二段少一个词，只改该字幕与明确指定的时长，保留其他资产版本。

## 回归用例

- 第二段时长变化可见
- 原始音轨仍独立
- 重开后字幕可改
- 未改画面与声音摘要无漂移

## 现有 LION 操作线索

- works:getProductTruth
- commercial:reviewReference
- works:story
- works:editorPackage
- works:creationReview
- works:orderStatus

## 尚待验证

- 宿主重开轨道和导出须实证
- 付费生成须另有经核价的授权订单

## 费用和隐私

本次新增费用上界为 0 元。遇付费、未知费用、跨客户、未批准外发、删除及真实发布一律停等。不得把客户私有字段、订单事实或密钥写入通用技能说明。只交付当前获准范围内的结果。

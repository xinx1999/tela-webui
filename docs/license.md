# 许可

本项目的许可分为三层，**互不覆盖**，使用前请分别确认：

### 1. Tela 引擎（BUSL-1.1）

Tela 由 ScrapeGraphAI Inc.（Sfumato AI）发布，采用 **Business Source License 1.1**。要点：

- **允许**：个人 / 非商业使用；学术或非营利研究；**总财务低于 100 万美元**的个人或实体可用于生产。
- **限制**：年营收 / 累计融资 / 年度预算任一达到或超过 **100 万美元**时，生产使用需商业授权；不得将 Tela 作为独立的通用托管推理 API 对外提供服务。
- **宽限期**：授权使用期间达到 100 万美元门槛后，有 60 天取得商业授权或停止生产使用。
- **转换**：当前版本于 **2030-12-07** 转为 Apache-2.0。
- 商业授权联系：enterprise@scrapegraphai.com

完整条款见 [Tela LICENSE](https://github.com/sfumato-ai/tela/blob/main/LICENSE) 与 [ENTERPRISE.md](https://github.com/sfumato-ai/tela/blob/main/ENTERPRISE.md)。

### 2. 模型权重（各自许可）

Tela 的 BUSL 许可**只覆盖软件本身，不授予任何第三方预训练权重的权利**。权重需遵守各自的许可：

- **MiniMax-H3 系列**（含 Comfy-Org 重打包、INT4、NVFP4、ostris VAE）：`MiniMax-H3 / MiniMax-H3-Image` 社区许可协议（`license: other`），见 [MiniMax-H3 LICENSE](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE)。使用前请自行阅读并接受。
- **AnyFlow2 LoRA**：Apache-2.0。
- **Singularity 换人权重**：第三方分发，许可以来源仓库为准。

下载、使用、再分发模型权重前，请确认你符合对应许可的要求。

### 3. 本仓库（tela-webui）

本仓库以 **MIT License** 开源，详见根目录 [LICENSE](../LICENSE) 文件。要点：

- 允许自由使用、复制、修改、合并、发布、分发、再授权和/或销售本仓库代码。
- 唯一条件是保留版权声明和许可声明。
- 代码按"原样"提供，不作任何担保。

**MIT 只覆盖本仓库的 WebUI 代码，不改变上方两层许可**：它不授予 Tela 引擎（BUSL-1.1）或任何模型权重的额外权利。你仍须单独遵守 Tela 引擎和所下载模型的许可条款。

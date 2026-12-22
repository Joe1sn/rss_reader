# 第三方组件说明

拾光 RSS 在运行时通过 `vendor/` 目录内置以下开源组件（由 `npm run vendor` 打包，不依赖 CDN 或远程脚本）：

| 组件 | 版本 | 用途 | 许可证 |
| --- | --- | --- | --- |
| [@mozilla/readability](https://github.com/mozilla/readability) | 0.6.0 | 从网页中提取正文，用于「提取全文」 | Apache-2.0 |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.2 | 净化订阅源与网页正文 HTML，防止 XSS | MPL-2.0 OR Apache-2.0 |
| [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) | 5.12.1 | 解析 RSS / Atom / RDF / OPML XML | MIT |
| [highlight.js](https://github.com/highlightjs/highlight.js) | 11.13.0 | 代码块语法高亮（21 种常用语言，精简打包） | BSD-3-Clause |

阅读区字体（`assets/fonts/`，自 [Typora Pixyll 主题](https://github.com/typora/typora-theme-pixyll) 的字体文件复制，供离线使用）：

| 字体 | 用途 | 许可证 |
| --- | --- | --- |
| [Merriweather](https://fonts.google.com/specimen/Merriweather)（Light / Bold，正体与斜体） | 文章正文、引用、表格与图注 | SIL Open Font License 1.1 |
| [Lato](https://fonts.google.com/specimen/Lato)（Light / Black，正体与斜体） | 文章标题与正文小标题 | SIL Open Font License 1.1 |

Pixyll 主题本身的排版规则参考自 [John Otander 的 Pixyll](https://github.com/johnotander/pixyll)（MIT License）与 Typora 的 Pixyll 主题实现；中文正文字体回退到系统自带的宋体（STSong / SimSun / Noto Serif SC），中文标题回退到系统黑体。

开发与测试依赖（不随扩展分发）：`esbuild`（MIT）、`jsdom`（MIT）、`fake-indexeddb`（Apache-2.0）、`playwright-core`（Apache-2.0）、`fflate`（MIT）。

各组件的完整许可证文本见其 npm 包或上游仓库。`vendor/` 文件中保留了构建时附带的许可证注释。

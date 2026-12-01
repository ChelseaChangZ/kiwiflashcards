# Kiwi Flashcards 🥝

个人英语闪卡 app：上传每天的复习 Excel，按记忆曲线练习词汇、句型和纠错，支持 AI 判分、发音和打卡日历。

在线使用：https://chelseachangz.github.io/kiwiflashcards/

## 怎么用
1. 打开「导入」，上传 `Daily_English_Review_YYYY-MM-DD.xlsx`（包含 Flashcards / Review / Vocabulary 三个 sheet）。
2. 首页选择「词汇卡 / 句型卡 / 纠错卡 / 全部混合」开始练习。
3. 点错了评分可以点 ↩ 回到上一张重新选（只能退一步）。电脑上可以用键盘：空格翻面，数字 1 / 2 / 3 = 忘了 / 模糊 / 记得，Q = 回到上一张（在输入框里打字时不会触发）。
4. 「设置」里填 Claude API key 后，输入作答可以由 AI 判分；还能设置练习目的（日常口语 / 专业正式 / 自动匹配）、发音口音、背面显示字段，以及导出和导入备份。

## Excel 格式
| Sheet | 列 |
|---|---|
| Flashcards | Pattern · 中文含义/语域 · 我的原句或实际情境 · 迁移例句 |
| Review | 要点 · 原表达/问题 · 更自然/专业的说法 · 场景 · 微练习（「Tomorrow’s 2-minute practice」那一行会显示在首页） |
| Vocabulary | 第 1 行 `Theme: …`，第 2 行表头 English · 中文 · 简单自然搭配 |

## 数据
所有卡片和学习记录都只保存在当前浏览器的 localStorage 里，不会上传到这个仓库。换设备时请用「设置 → 导出备份 / 导入备份」。

## GitHub 同步（可选）
在「设置 → GitHub 同步」里填一把只对私有数据仓库（默认 `kiwiflashcards-data`）有 Contents 读写权限的 fine-grained token。app 会写入两个文件：
- `backup.json`：完整备份，可在新设备上「从云端恢复」
- `status.json`：打卡摘要（连续打卡、今天/昨天练了多少、到明天要复习多少张），方便别的工具读取

token 和 Claude API key 都只保存在浏览器里，不会进备份，也不会被同步。

## 技术
纯静态网页（`index.html` + `app.js` + `style.css`），不需要构建。Excel 解析使用 SheetJS（`vendor/xlsx.full.min.js`，Apache-2.0）。

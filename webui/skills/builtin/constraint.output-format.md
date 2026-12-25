---
id: constraint.output-format
name: 分段与长度约束
version: 1.0.0
layer: constraint
priority: 30
constraints:
  max_chars: 7000
  section_order: strict
issue_messages:
  empty_prompt: 提示词为空
  max_chars_exceeded: 提示词超过 {max_chars} 字符上限
  bare_separator: "|| 前后必须有空格或换行，字段内不能出现 ||"
  explicit_segments_mismatch: 没有按要求输出 {count} 个由 || 分隔的非空分段（当前 {actual} 段）
  segment_structure_changed: 改变了提示词的 || 分段结构（原文 {source} 段，返回 {actual} 段）
  beat_schema_mismatch: 各分段的字段结构必须一致
  source_schema_mismatch: 字段结构与原文不一致，请保持原文的字段结构与顺序
  missing_source_fields: 缺少原文已有字段：{names}
---
字段之间只用换行分隔，字段内不能出现 ||。
|| 只能用于窗口/分段边界，前后必须有空格或换行（写成“ || ”），
禁止写成裸 ||、禁止紧贴文字，每个 || 前后都必须保留空格或换行。
保留用户原有的 || 分段数量和顺序；只有一段时不要擅自拆成多段。
整条提示词（包含所有分段）不得超过 7000 字符。

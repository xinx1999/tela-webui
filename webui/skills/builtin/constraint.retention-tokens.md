---
id: constraint.retention-tokens
name: 标准保留词
version: 1.0.0
layer: constraint
priority: 33
when_all: [is_video_prompt]
constraints:
  retention_tokens: [fully_preserved, partially_preserved, attribute_transfer, weak_reference]
issue_messages:
  invalid_retention_words: 使用了非标准保留词：{words}，只能使用 {allowed}
---
标准保留词只能使用 fully_preserved、partially_preserved、attribute_transfer、
weak_reference，禁止 fully_copy 等非标准保留词。

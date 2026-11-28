# IELTS Cambridge Knowledge Base — Extraction Specification

Tài liệu quy chuẩn bắt buộc cho mọi bài Reading / Listening được nạp vào `data/cam<book>/cam<book>-t<test>-<r|l><part>.json`.

## 1. Quy ước đặt tên file & metadata
- Đường dẫn: `D:\WEBSITE CAMBRIDGE\data\cam<book>\cam<book>-t<test>-<r|l><part>.json`
- Ví dụ Reading: `data/cam16/cam16-t3-r1.json` → `id: "cam16-t3-r1"`, `skill: "reading"`, `part: "Passage 1"`
- Ví dụ Listening: `data/cam16/cam16-t3-l1.json` → `id: "cam16-t3-l1"`, `skill: "listening"`, `part: "Part 1"`

## 2. Danh sách 16 chủ đề cố định (CHỈ ĐƯỢC DÙNG ĐÚNG CHÍNH TẢ)
1. `Environment & Nature`
2. `Technology & Innovation`
3. `Education & Learning`
4. `Health & Medicine`
5. `History & Archaeology`
6. `Culture, Art & Language`
7. `Business & Economy`
8. `Work & Career`
9. `Society & Demographics`
10. `Urbanization & Architecture`
11. `Transport & Infrastructure`
12. `Science & Space`
13. `Agriculture & Food`
14. `Media & Communication`
15. `Law, Crime & Governance`
16. `Travel, Leisure & Sports`

## 3. Định mức chất lượng tối thiểu (KPI mỗi bài Reading / Listening)
- `passage_text`: mảng các đoạn văn **đầy đủ 100% nguyên văn** (bỏ dòng `Autosaved @ ...` nếu có). Nếu bài Reading có nhãn đoạn `A`, `B`, `C`… thì giữ `A. ...`, `B. ...` ở đầu đoạn. Nếu là bài Listening thì lưu đầy đủ audio transcript (giữ nhãn người nói nếu là hội thoại, VD `MAN: ...`, `WOMAN: ...`).
- `glossary`: mảng giải nghĩa thuật ngữ cuối bài (nếu có, không có thì để `[]`).
- `questions`: đầy đủ 100% nhóm câu hỏi (`group`, `instruction`, `items: [{ num, text, answer }]`).
  - Câu Multiple Choice (A–D/E): ghi gọn dạng `"Câu dẫn: (A) ... | (B) ... | (C) ... | (D) ..."` hoặc dùng mảng `"options": ["(A) ...", "(B) ..."]`.
  - Danh sách chọn (Headings / Word Box / People): đặt trong `instruction` ngăn cách bằng ` | ` (VD: `(A) ... | (B) ...`).
  - Đáp án `answer` phải được kiểm chứng chính xác 100% theo bài đọc / transcript.
- `vocab`: trích **TOÀN BỘ** từ vựng B1–C2 có trong cả bài đọc/transcript lẫn câu hỏi (không giới hạn trần số lượng, tối thiểu >= 45 từ/bài Reading; đầy đủ cả B1, B2, C1, C2; chỉ bỏ A1–A2 và tên riêng), đưa về dạng nguyên thể (**lemma**), đủ trường:
  `word`, `ipa`, `pos`, `cefr`, `topics`, `meaning_vi`, `word_family`, `found_in` (`"passage"` | `"question"` | `"both"`), `context`.
- `collocations`: trích **TOÀN BỘ** cụm collocations học thuật hay có trong cả bài đọc/transcript lẫn câu hỏi (không giới hạn trần số lượng, tối thiểu >= 25 cụm/bài Reading), đủ trường:
  `phrase`, `cefr`, `topics`, `meaning_vi`, `found_in`, `context`.
- `phrasal_verbs`: (**BẮT BUỘC đối với mọi bài Listening**, tùy chọn với Reading) trích **TOÀN BỘ** cụm động từ (Phrasal Verbs) xuất hiện trong cả transcript lẫn câu hỏi (đưa động từ về nguyên thể, VD `"look forward to"`, `"put off"`, `"come across"`, `"sort out"`), đủ trường:
  `phrase`, `cefr` (`"B1"` | `"B2"` | `"C1"` | `"C2"`), `topics`, `meaning_vi`, `found_in` (`"passage"` | `"question"` | `"both"`), `context`.
- `paraphrases`: đối chiếu đầy đủ **tất cả các câu hỏi có căn cứ trong bài** (trừ câu `NOT GIVEN`), đủ trường:
  `question_num` (VD `"Q1"`), `in_question`, `in_passage`, `topics`.
  - **QUAN TRỌNG:** `in_passage` phải là một đoạn trích **liên tục, khớp nguyên văn 100%** với `passage_text` (không dùng dấu `...` ở giữa) để nút **📍 Dóng** trên web tô sáng chính xác.

## 4. Kiểm định bắt buộc sau khi tạo file
Chạy `node "D:\WEBSITE CAMBRIDGE\build.js"` và đảm bảo:
- Không có lỗi schema hoặc sai chính tả `topics`.
- Không có `paraphrase.in_passage` nào bị báo không khớp `passage_text`.
- Bổ sung các từ lặp lại bị sót (nếu bộ kiểm định cảnh báo) để bộ lọc Tần suất (`×2`, `×3`, `×4 bài`) chính xác tuyệt đối.

# IELTS Cambridge Knowledge Base (`tuhocielts`)

Kho kiến thức từ vựng, collocations và paraphrases IELTS Cambridge (HTML5, CSS3, Vanilla JavaScript — chạy trực tiếp trên GitHub Pages).

## Cập nhật dữ liệu mới
1. Thêm hoặc sửa file bài học trong `data/cam<số>/cam<số>-t<test>-<r|l><phần>.json`.
2. Chạy lệnh build để gộp dữ liệu và khử trùng lặp:
   ```bash
   node build.js
   ```
3. Đẩy lên GitHub:
   ```bash
   git add .
   git commit -m "Update passages"
   git push
   ```

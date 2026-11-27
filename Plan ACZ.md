# Kế hoạch & Tiến độ Dự án Ashen Crown Z

Tài liệu này ghi nhận toàn bộ quá trình thực hiện, các bước đã hoàn thành và kế hoạch tiếp theo của dự án.

---

## 📋 TIẾN ĐỘ TỔNG QUAN

### ✅ Giai đoạn 0: Dịch thuật sang tiếng Việt
*Trạng thái: Đã hoàn thành*
- [x] Dịch tài liệu hướng dẫn `README.md`.
- [x] Dịch toàn bộ chuỗi UI, tài nguyên trong `UIScene.ts`.
- [x] Dịch các thông báo hệ thống, lệnh điều khiển trong `GameScene.ts`.
- [x] Dịch các chuỗi hiệu ứng trong `EffectsSystem.ts`.

### ✅ Giai đoạn 1: Tối ưu hóa & Dọn dẹp
*Trạng thái: Đã hoàn thành*
- [x] Loại bỏ thuộc tính `scene` không sử dụng trong `Entity.ts`.
- [x] Dọn dẹp các hằng số thừa trong `BootScene.ts`.
- [x] Xóa import và thuộc tính `difficulty` không dùng trong `UIScene.ts`.
- [x] Xóa `ambientGain` trong `AudioSystem.ts`.
- [x] Tối ưu hóa ngân sách hạt (Particle) và tham số thừa trong `ParticleFX.ts`.
- [x] Sửa lỗi gán thuộc tính không tồn tại trong `UIScene.ts`.

---

## 🚀 KẾ HOẠCH NÂNG CẤP TIẾP THEO

### ✅ Giai đoạn 2: Nâng cấp Tính năng & Sửa lỗi (Đã hoàn thành)

#### 1. Hệ thống Nâng cấp (Upgrade System)
- [x] Định nghĩa cấu trúc dữ liệu nâng cấp trong `config.ts`.
- [x] Tích hợp logic và trừ tài nguyên trong `Economy.ts`.
- [x] Thiết kế giao diện và hiển thị tiến trình trong `UIScene.ts`.
- [x] Áp dụng chỉ số cộng thêm vào `Unit.ts`.

#### 2. Hệ thống Lưu/Tải Game (Save/Load)
- [x] Xây dựng module `SaveSystem.ts` lưu vào `localStorage`.
- [x] Khôi phục trạng thái thực thể và tài nguyên khi tải game.
- [x] **Bổ sung**: Thêm nút **Chơi mới** để bắt đầu lại từ đầu.
- [x] **Bổ sung**: **Tự động lưu** game khi người dùng đóng/tải lại trình duyệt.

#### 3. Sửa lỗi & Cải tiến Trí tuệ Nhân tạo (AI)
- [x] Sửa lỗi AI thụ động (không xây nhà, không mua lính) do lỗi giới hạn thời gian trùng lặp.
- [x] Khôi phục khả năng tấn công và phát triển kinh tế của AI.

### ✅ Giai đoạn 3: Địa hình & Tương tác Nâng cao (Warcraft-like) (Đã hoàn thành)
- [x] Cố định một số cụm rừng và hồ nước chiến lược.
- [x] Rê chuột (Hover) hiện thông tin nhanh của thực thể.
- [x] Click chọn xem thông tin Tài nguyên (Vàng/Gỗ còn lại).
- [x] Click chọn xem thông tin Kẻ địch (Quân lính/Nhà cửa).

### ✅ Giai đoạn 4: Hệ thống Anh Hùng (Hero System) (Đã hoàn thành)
- [x] Thêm công trình Legacy Shrine (Giới hạn 1) — vẽ texture riêng (đền bí ẩn tím có vòng rune).
- [x] Tạo Hero Kaelen (Cận chiến, kỹ năng Lửa) — nội tại Thiêu Đốt, chủ động Phun Lửa [R].
- [x] Tạo Hero Lyra (Tầm xa, kỹ năng Hỗ trợ) — nội tại Hào Quang Giáp, chủ động Ánh Sáng Cứu Rỗi [R].
- [x] Hiệu ứng xuất hiện đặc biệt (beam ánh sáng + shockwave + particles) khi Hero ra đời.
- [x] Cơ chế Hồi sinh lũy tiến tại Legacy Shrine (thời gian & vàng tăng theo số lần chết và thời gian trận).
- [x] Nâng cấp AI biết xây Legacy Shrine và mua Hero tự động.

---

*Cập nhật lần cuối: 2026-04-25*

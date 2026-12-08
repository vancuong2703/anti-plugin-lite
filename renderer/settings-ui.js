// Declarative description of the Settings tab. One entry per settings key except `enabled`.
const T = 'toggle';

export const SETTINGS_UI = [
  { group: 'Giao diện', key: 'composerBar', label: 'Thanh chỉ báo khung nhập', description: 'Quota 5h, quota tuần, context và tốc độ token cạnh nút chọn model.', kind: T },
  {
    group: 'Giao diện', key: 'quotaPollSeconds', label: 'Chu kỳ cập nhật quota', description: 'Tần suất tự động làm mới quota khi cửa sổ đang mở.', kind: 'select', dependsOn: 'composerBar',
    options: [
      [10, '10 giây', 'Cập nhật nhanh nhất khi đang dùng liên tục.'],
      [20, '20 giây', 'Cập nhật nhanh, cân bằng tần suất kiểm tra.'],
      [30, '30 giây', 'Mặc định, tự làm mới đều đặn mỗi 30 giây.'],
      [60, '60 giây', 'Cập nhật mỗi phút, giảm số lần gọi.'],
      [120, '2 phút', 'Phù hợp khi chỉ cần theo dõi tổng quan.'],
      [300, '5 phút', 'Ít làm mới nhất, có thể bấm Làm mới thủ công.'],
    ],
  },
  { group: 'Giao diện', key: 'quota5hColor', label: 'Màu vòng quota 5 giờ', description: 'Màu viền vòng tròn quota 5 giờ trên thanh chỉ báo.', kind: 'color', dependsOn: 'composerBar' },
  { group: 'Giao diện', key: 'quotaWeekColor', label: 'Màu vòng quota tuần', description: 'Màu viền vòng tròn quota tuần trên thanh chỉ báo.', kind: 'color', dependsOn: 'composerBar' },
  { group: 'Giao diện', key: 'contextColor', label: 'Màu vòng context', description: 'Màu viền vòng tròn cửa sổ ngữ cảnh trên thanh chỉ báo.', kind: 'color', dependsOn: 'composerBar' },
  { group: 'Giao diện', key: 'outline', label: 'Luôn hiện mục lục hội thoại', description: 'Giữ thanh điều hướng các lượt luôn hiển thị.', kind: T },
  { group: 'Giao diện', key: 'vietnamese', label: 'Giao diện tiếng Việt', description: 'Dịch menu, nút và hộp thoại. Không dịch nội dung chat.', kind: T },
  { group: 'Giao diện', key: 'turnTiming', label: 'Thời lượng mỗi lượt', description: 'Hiện thời gian hoàn thành ở đầu mỗi lượt trả lời.', kind: T },
  { group: 'Giao diện', key: 'toolToggle', label: 'Bấm thời lượng để mở/đóng công cụ', description: 'Bấm nhãn thời lượng để mở hoặc thu gọn chi tiết công cụ của lượt.', kind: T, dependsOn: 'turnTiming' },
  { group: 'Giao diện', key: 'compact', label: 'Bố cục thu gọn', description: 'Giảm khoảng trắng, giữ nguyên cỡ chữ.', kind: T },
  { group: 'Dữ liệu', key: 'tokenStats', label: 'Thống kê token', description: 'Token từng hội thoại trong popover context và trang Thống kê.', kind: T },
  { group: 'Dữ liệu', key: 'fullTextSearch', label: 'Tìm kiếm toàn văn', description: 'Tìm trong nội dung tin nhắn, code và lệnh ngay trong ô tìm hội thoại.', kind: T },
  { group: 'Dữ liệu', key: 'subagentInfo', label: 'Thông tin subagent', description: 'Model, context, token và chi phí ước tính của từng subagent.', kind: T },
  { group: 'Dữ liệu', key: 'exportMarkdown', label: 'Xuất Markdown', description: 'Thêm mục Xuất Markdown vào menu hội thoại.', kind: T },
  { group: 'Agent', key: 'stageUpdates', label: 'Cập nhật theo giai đoạn', description: 'Agent báo tiến độ ngắn trong lúc làm việc.', kind: T },
  { group: 'Agent', key: 'efficientIO', label: 'Tìm kiếm & đọc song song', description: 'Agent gom các thao tác tìm và đọc độc lập vào một lượt.', kind: T },
  {
    group: 'Agent', key: 'contextLimit', label: 'Giới hạn context', description: 'Tự nén context khi vượt ngưỡng.', kind: 'select',
    options: [
      [0, 'Tắt', 'Không giới hạn, dùng mức mặc định của model.'],
      [256000, '256K', 'Tự nén sớm để giữ ngữ cảnh gọn nhẹ.'],
      [500000, '500K', 'Cân bằng giữa độ dài hội thoại và tốc độ.'],
      [1000000, '1M', 'Giữ lịch sử dài tối đa trước khi nén.'],
    ],
  },
  { group: 'Agent', key: 'externalModels', label: 'Model API ngoài', description: 'Cho phép gắn API key ngoài (OpenAI, Anthropic, Gemini, OpenRouter, Ollama…) để dùng trực tiếp hoặc làm subagent.', kind: T },
  {
    group: 'Agent', key: 'externalMode', label: 'Chế độ dùng API ngoài', description: 'Chọn dùng Antigravity mặc định, chạy trực tiếp bằng API key (0 quota Agy), hoặc Orchestrator giao việc cho subagent ngoài.', kind: 'select', dependsOn: 'externalModels',
    options: [
      ['native', 'Mặc định (Antigravity)', 'Dùng model và quota Antigravity như bình thường.'],
      ['direct', 'Trực tiếp bằng API key (0 quota Agy)', 'Gửi thẳng tới model API ngoài trong ngăn chat trực tiếp, không tốn quota Antigravity.'],
      ['orchestrator', 'Orchestrator / Subagent ngoài', 'Antigravity điều phối và giao việc cho model API ngoài qua MCP.'],
    ],
  },
  { group: 'Agent', key: 'externalSubagents', label: 'Cho phép Subagent ngoài (MCP)', description: 'Cho phép Antigravity gọi model API ngoài qua công cụ MCP external_ask và external_worker_run.', kind: T, dependsOn: 'externalModels' },
  {
    group: 'Agent', key: 'externalPermission', label: 'Quyền công cụ của model ngoài', description: 'Giới hạn quyền tối đa khi model API ngoài thao tác trong workspace.', kind: 'select', dependsOn: 'externalModels',
    options: [
      ['read-only', 'Chỉ đọc', 'Chỉ cho phép đọc và tìm kiếm file trong workspace.'],
      ['workspace-write', 'Đọc & sửa file', 'Cho phép đọc, tìm kiếm và chỉnh sửa file trong workspace.'],
      ['workspace-exec', 'Đọc, sửa & chạy lệnh', 'Cho phép đọc, sửa file và chạy lệnh terminal trong workspace.'],
    ],
  },
  { group: 'Agent', key: 'externalDefaultModel', label: 'Model API mặc định', description: 'Model dùng cho chế độ API trực tiếp và Subagent ngoài (quản lý ở mục Nhà cung cấp API).', kind: 'model-ref', dependsOn: 'externalModels' },
  { group: 'Hội thoại', key: 'branching', label: 'Phân nhánh hội thoại', description: 'Thêm mục Phân nhánh vào menu hội thoại và nút ở chân mỗi câu trả lời.', kind: T },
  { group: 'Hội thoại', key: 'messageEdit', label: 'Sửa tin nhắn', description: 'Sửa tin nhắn của bạn ngay tại chỗ rồi tạo lại từ lượt đó.', kind: T },
  { group: 'Hội thoại', key: 'fileMenu', label: 'Menu chuột phải cho file', description: 'Chuột phải vào liên kết file trong chat hoặc cây Files để mở bằng ứng dụng, mở thư mục, sao chép đường dẫn hoặc đính kèm.', kind: T },
  { group: 'Hội thoại', key: 'runningGroup', label: 'Nhóm hội thoại đang chạy', description: 'Ghim các hội thoại đang chạy, subagent và mục chờ duyệt lên đầu thanh bên.', kind: T },
  { group: 'Hội thoại', key: 'importer', label: 'Nhập hội thoại', description: '', kind: T },
];

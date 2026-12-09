// Declarative description of the Settings tab. One entry per settings key except `enabled`.
const T = 'toggle';

const GROUP_EN = {
  'Giao diện': 'Interface',
  'Dữ liệu': 'Data',
  Agent: 'Agent',
  'Hội thoại': 'Conversations',
};

export function localizeGroup(group, lang = 'vi') {
  return lang === 'en' ? (GROUP_EN[group] || group) : group;
}

export function localizeSetting(entry, lang = 'vi') {
  if (!entry || lang !== 'en') return entry;
  return {
    ...entry,
    label: entry.labelEn || entry.label,
    description: entry.descriptionEn ?? entry.description,
    options: entry.optionsEn || entry.options,
  };
}

export const SETTINGS_UI = [
  {
    group: 'Giao diện', key: 'language', label: 'Ngôn ngữ', labelEn: 'Language',
    description: 'Chuyển ngôn ngữ hiển thị giữa Tiếng Việt và English cho Agy Lite và giao diện Antigravity.',
    descriptionEn: 'Switch display language between Vietnamese and English for Agy Lite and Antigravity UI.',
    kind: 'select',
    options: [
      ['vi', 'Tiếng Việt', 'Hiển thị giao diện tiếng Việt (tự bật dịch Antigravity).'],
      ['en', 'English', 'Hiển thị giao diện tiếng Anh (tắt dịch tiếng Việt).'],
    ],
    optionsEn: [
      ['vi', 'Tiếng Việt', 'Display interface in Vietnamese (enables Antigravity Vietnamese UI).'],
      ['en', 'English', 'Display interface in English (disables Vietnamese UI translation).'],
    ],
  },
  {
    group: 'Giao diện', key: 'composerBar', label: 'Thanh chỉ báo khung nhập', labelEn: 'Composer indicator bar',
    description: 'Quota 5h, quota tuần, context và tốc độ token cạnh nút chọn model.',
    descriptionEn: '5h quota, weekly quota, context window and token speed next to the model selector.',
    kind: T,
  },
  {
    group: 'Giao diện', key: 'quotaPollSeconds', label: 'Chu kỳ cập nhật quota', labelEn: 'Quota refresh interval',
    description: 'Tần suất tự động làm mới quota khi cửa sổ đang mở.',
    descriptionEn: 'How often quota refreshes automatically while the window is open.',
    kind: 'select', dependsOn: 'composerBar',
    options: [
      [10, '10 giây', 'Cập nhật nhanh nhất khi đang dùng liên tục.'],
      [20, '20 giây', 'Cập nhật nhanh, cân bằng tần suất kiểm tra.'],
      [30, '30 giây', 'Mặc định, tự làm mới đều đặn mỗi 30 giây.'],
      [60, '60 giây', 'Cập nhật mỗi phút, giảm số lần gọi.'],
      [120, '2 phút', 'Phù hợp khi chỉ cần theo dõi tổng quan.'],
      [300, '5 phút', 'Ít làm mới nhất, có thể bấm Làm mới thủ công.'],
    ],
    optionsEn: [
      [10, '10 sec', 'Fastest updates during continuous usage.'],
      [20, '20 sec', 'Quick updates with balanced polling.'],
      [30, '30 sec', 'Default, refreshes every 30 seconds.'],
      [60, '60 sec', 'Refreshes every minute with fewer calls.'],
      [120, '2 min', 'Good for general monitoring.'],
      [300, '5 min', 'Lowest frequency; use Refresh manually anytime.'],
    ],
  },
  {
    group: 'Giao diện', key: 'quota5hColor', label: 'Màu vòng quota 5 giờ', labelEn: '5h quota ring color',
    description: 'Màu viền vòng tròn quota 5 giờ trên thanh chỉ báo.',
    descriptionEn: 'Ring stroke color for the 5-hour quota indicator.',
    kind: 'color', dependsOn: 'composerBar',
  },
  {
    group: 'Giao diện', key: 'quotaWeekColor', label: 'Màu vòng quota tuần', labelEn: 'Weekly quota ring color',
    description: 'Màu viền vòng tròn quota tuần trên thanh chỉ báo.',
    descriptionEn: 'Ring stroke color for the weekly quota indicator.',
    kind: 'color', dependsOn: 'composerBar',
  },
  {
    group: 'Giao diện', key: 'contextColor', label: 'Màu vòng context', labelEn: 'Context ring color',
    description: 'Màu viền vòng tròn cửa sổ ngữ cảnh trên thanh chỉ báo.',
    descriptionEn: 'Ring stroke color for the context window indicator.',
    kind: 'color', dependsOn: 'composerBar',
  },
  {
    group: 'Giao diện', key: 'outline', label: 'Luôn hiện mục lục hội thoại', labelEn: 'Always show conversation outline',
    description: 'Giữ thanh điều hướng các lượt luôn hiển thị.',
    descriptionEn: 'Keep the turn navigation bar always visible.',
    kind: T,
  },
  {
    group: 'Giao diện', key: 'vietnamese', label: 'Giao diện tiếng Việt', labelEn: 'Vietnamese Antigravity UI',
    description: 'Dịch menu, nút và hộp thoại của Antigravity sang tiếng Việt. Không dịch nội dung chat.',
    descriptionEn: 'Translate Antigravity menus, buttons, and dialogs into Vietnamese. Chat content stays untouched.',
    kind: T,
  },
  {
    group: 'Giao diện', key: 'turnTiming', label: 'Thời lượng mỗi lượt', labelEn: 'Turn duration labels',
    description: 'Hiện thời gian hoàn thành ở đầu mỗi lượt trả lời.',
    descriptionEn: 'Show elapsed completion time on each assistant turn.',
    kind: T,
  },
  {
    group: 'Giao diện', key: 'toolToggle', label: 'Bấm thời lượng để mở/đóng công cụ', labelEn: 'Click duration to toggle tools',
    description: 'Bấm nhãn thời lượng để mở hoặc thu gọn chi tiết công cụ của lượt.',
    descriptionEn: 'Click the turn duration label to expand or collapse tool details.',
    kind: T, dependsOn: 'turnTiming',
  },
  {
    group: 'Giao diện', key: 'compact', label: 'Bố cục thu gọn', labelEn: 'Compact layout',
    description: 'Giảm khoảng trắng, giữ nguyên cỡ chữ.',
    descriptionEn: 'Reduce spacing while preserving font sizes.',
    kind: T,
  },
  {
    group: 'Dữ liệu', key: 'tokenStats', label: 'Thống kê token', labelEn: 'Token statistics',
    description: 'Token từng hội thoại trong popover context và trang Thống kê.',
    descriptionEn: 'Per-conversation token stats in the context popover and Stats page.',
    kind: T,
  },
  {
    group: 'Dữ liệu', key: 'accountHistory', label: 'Lưu lịch sử tài khoản', labelEn: 'Account login history',
    description: 'Lưu tài khoản đã đăng nhập, dự đoán thời gian hồi 100% quota khi đã đăng xuất và gắn nhãn Sẵn sàng.',
    descriptionEn: 'Track signed-in accounts, predict 100% quota recovery while signed out, and label accounts Ready once full.',
    kind: T,
  },
  {
    group: 'Dữ liệu', key: 'fullTextSearch', label: 'Tìm kiếm toàn văn', labelEn: 'Full-text search',
    description: 'Tìm trong nội dung tin nhắn, code và lệnh ngay trong ô tìm hội thoại.',
    descriptionEn: 'Search inside message text, code, and commands from the conversation search box.',
    kind: T,
  },
  {
    group: 'Dữ liệu', key: 'subagentInfo', label: 'Thông tin subagent', labelEn: 'Subagent telemetry',
    description: 'Model, context, token và chi phí ước tính của từng subagent.',
    descriptionEn: 'Model, context, tokens, and estimated cost per subagent.',
    kind: T,
  },
  {
    group: 'Dữ liệu', key: 'exportMarkdown', label: 'Xuất Markdown', labelEn: 'Export Markdown',
    description: 'Thêm mục Xuất Markdown vào menu hội thoại.',
    descriptionEn: 'Add an Export Markdown action to the conversation menu.',
    kind: T,
  },
  {
    group: 'Agent', key: 'stageUpdates', label: 'Cập nhật theo giai đoạn', labelEn: 'Stage progress updates',
    description: 'Agent báo tiến độ ngắn trong lúc làm việc.',
    descriptionEn: 'Have the agent share concise progress updates while working.',
    kind: T,
  },
  {
    group: 'Agent', key: 'efficientIO', label: 'Tìm kiếm & đọc song song', labelEn: 'Efficient parallel I/O',
    description: 'Agent gom các thao tác tìm và đọc độc lập vào một lượt.',
    descriptionEn: 'Batch independent search and file-read calls to reduce round trips.',
    kind: T,
  },
  {
    group: 'Agent', key: 'contextLimit', label: 'Giới hạn context', labelEn: 'Context limit',
    description: 'Tự nén context khi vượt ngưỡng.',
    descriptionEn: 'Auto-compact context once it exceeds the selected threshold.',
    kind: 'select',
    options: [
      [0, 'Tắt', 'Không giới hạn, dùng mức mặc định của model.'],
      [256000, '256K', 'Tự nén sớm để giữ ngữ cảnh gọn nhẹ.'],
      [500000, '500K', 'Cân bằng giữa độ dài hội thoại và tốc độ.'],
      [1000000, '1M', 'Giữ lịch sử dài tối đa trước khi nén.'],
    ],
    optionsEn: [
      [0, 'Off', 'No custom limit; use the model default.'],
      [256000, '256K', 'Compact early to keep context lean.'],
      [500000, '500K', 'Balance conversation length and speed.'],
      [1000000, '1M', 'Keep maximum history before compacting.'],
    ],
  },
  {
    group: 'Agent', key: 'externalModels', label: 'Model API ngoài', labelEn: 'External API models',
    description: 'Cho phép gắn API key ngoài (OpenAI, Anthropic, Gemini, OpenRouter, Ollama…) để dùng trực tiếp hoặc làm subagent.',
    descriptionEn: 'Attach external API keys (OpenAI, Anthropic, Gemini, OpenRouter, Ollama…) for direct use or subagents.',
    kind: T,
  },
  {
    group: 'Agent', key: 'externalMode', label: 'Chế độ dùng API ngoài', labelEn: 'External API mode',
    description: 'Chọn dùng Antigravity mặc định, chạy trực tiếp bằng API key (0 quota Agy), hoặc Orchestrator giao việc cho subagent ngoài.',
    descriptionEn: 'Use native Antigravity, run directly via your API key (0 Agy quota), or Orchestrator delegating to external subagents.',
    kind: 'select', dependsOn: 'externalModels',
    options: [
      ['native', 'Mặc định (Antigravity)', 'Dùng model và quota Antigravity như bình thường.'],
      ['direct', 'Trực tiếp bằng API key (0 quota Agy)', 'Gửi thẳng tới model API ngoài trong ngăn chat trực tiếp, không tốn quota Antigravity.'],
      ['orchestrator', 'Orchestrator / Subagent ngoài', 'Antigravity điều phối và giao việc cho model API ngoài qua MCP.'],
    ],
    optionsEn: [
      ['native', 'Default (Antigravity)', 'Use Antigravity models and quota normally.'],
      ['direct', 'Direct API key (0 Agy quota)', 'Send directly to your external API model in the Direct Chat drawer with zero Antigravity quota used.'],
      ['orchestrator', 'Orchestrator / External Subagent', 'Antigravity orchestrates and delegates work to your external API model via MCP.'],
    ],
  },
  {
    group: 'Agent', key: 'externalSubagents', label: 'Cho phép Subagent ngoài (MCP)', labelEn: 'Allow External Subagents (MCP)',
    description: 'Cho phép Antigravity gọi model API ngoài qua công cụ MCP external_ask và external_worker_run.',
    descriptionEn: 'Allow Antigravity to invoke your external API model via MCP tools external_ask and external_worker_run.',
    kind: T, dependsOn: 'externalModels',
  },
  {
    group: 'Agent', key: 'externalPermission', label: 'Quyền công cụ của model ngoài', labelEn: 'External model tool permission',
    description: 'Giới hạn quyền tối đa khi model API ngoài thao tác trong workspace.',
    descriptionEn: 'Maximum workspace permission ceiling for external API models.',
    kind: 'select', dependsOn: 'externalModels',
    options: [
      ['read-only', 'Chỉ đọc', 'Chỉ cho phép đọc và tìm kiếm file trong workspace.'],
      ['ask', 'Hỏi mỗi lần', 'Mặc định: hỏi xác nhận trước mỗi lần ghi/sửa file hoặc chạy lệnh (Một lần / Luôn cho workspace này / Từ chối).'],
      ['workspace-write', 'Đọc & sửa file (tự cho phép)', 'Tự động cho phép đọc, tìm kiếm và chỉnh sửa file trong workspace không cần hỏi.'],
      ['workspace-exec', 'Đọc, sửa & chạy lệnh (tự cho phép)', 'Tự động cho phép đọc, sửa file và chạy lệnh terminal trong workspace không cần hỏi.'],
    ],
    optionsEn: [
      ['read-only', 'Read only', 'Allow only reading and searching workspace files.'],
      ['ask', 'Ask every time', 'Default: ask before each file write/edit or command (Once / Always for this workspace / Deny).'],
      ['workspace-write', 'Read & edit files (auto-allow)', 'Automatically allow reading, searching, and editing workspace files without prompting.'],
      ['workspace-exec', 'Read, edit & run commands (auto-allow)', 'Automatically allow reading, editing files, and running workspace commands without prompting.'],
    ],
  },
  {
    group: 'Agent', key: 'externalDefaultModel', label: 'Model API mặc định', labelEn: 'Default external API model',
    description: 'Model dùng cho chế độ API trực tiếp và Subagent ngoài (quản lý ở mục Nhà cung cấp API).',
    descriptionEn: 'Model used for Direct API mode and External Subagents (managed in API Providers).',
    kind: 'model-ref', dependsOn: 'externalModels',
  },
  {
    group: 'Hội thoại', key: 'branching', label: 'Phân nhánh hội thoại', labelEn: 'Conversation branching',
    description: 'Thêm mục Phân nhánh vào menu hội thoại và nút ở chân mỗi câu trả lời.',
    descriptionEn: 'Add Branch to the conversation menu and a branch button under each assistant response.',
    kind: T,
  },
  {
    group: 'Hội thoại', key: 'messageEdit', label: 'Sửa tin nhắn', labelEn: 'Inline message editing',
    description: 'Sửa tin nhắn của bạn ngay tại chỗ rồi tạo lại từ lượt đó.',
    descriptionEn: 'Edit your message inline and regenerate from that turn.',
    kind: T,
  },
  {
    group: 'Hội thoại', key: 'fileMenu', label: 'Menu chuột phải cho file', labelEn: 'File context menu',
    description: 'Chuột phải vào liên kết file trong chat hoặc cây Files để mở bằng ứng dụng, mở thư mục, sao chép đường dẫn hoặc đính kèm.',
    descriptionEn: 'Right-click file links in chat or the Files tree to open with apps, reveal in Explorer, copy path, or attach.',
    kind: T,
  },
  {
    group: 'Hội thoại', key: 'runningGroup', label: 'Nhóm hội thoại đang chạy', labelEn: 'Sidebar running group',
    description: 'Ghim các hội thoại đang chạy, subagent và mục chờ duyệt lên đầu thanh bên.',
    descriptionEn: 'Pin running conversations, active subagents, and approval alerts at the top of the sidebar.',
    kind: T,
  },
  {
    group: 'Hội thoại', key: 'moveConversation', label: 'Chuyển dự án cho hội thoại local', labelEn: 'Move local conversations',
    description: 'Thêm mục Chuyển sang dự án… vào menu hội thoại local để chuyển nguyên trạng lịch sử và thư mục làm việc sang dự án khác (không gửi prompt mới).',
    descriptionEn: 'Add Move to project… to local conversation menus to move the original thread and workspace intact without sending a new prompt.',
    kind: T,
  },
  {
    group: 'Hội thoại', key: 'importer', label: 'Nhập dữ liệu (Claude Code & ChatGPT / Codex)', labelEn: 'Data importer (Claude Code & ChatGPT / Codex)',
    description: 'Tự động quét và nhập dự án, hội thoại gốc, bộ nhớ, MCP và kỹ năng từ Claude Code, ứng dụng ChatGPT / Codex và ChatGPT Web Export.',
    descriptionEn: 'Automatically scan and import projects, native conversations, memories, MCP servers, and skills from Claude Code, ChatGPT / Codex App, and ChatGPT Web Export.',
    kind: T,
  },
];

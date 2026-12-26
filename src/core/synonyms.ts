/**
 * Lightweight zero-dependency Chinese-to-English intent synonym expansion
 * shared by both discovery search and MCP App UI search.
 */
const ZH_TO_EN_SYNONYMS: Array<[string, string[]]> = [
  ['视频', ['video', 'ffmpeg', 'premiere', 'davinci', 'remotion', 'motion']],
  ['剪辑', ['video', 'premiere', 'davinci', 'ffmpeg', 'edit', 'cut']],
  ['剪视频', ['video', 'premiere', 'davinci', 'ffmpeg']],
  ['字幕', ['caption', 'captions', 'subtitle', 'subtitles', 'srt', 'embedded-captions']],
  ['音频', ['audio', 'speech', 'voice', 'ffmpeg']],
  ['分镜', ['storyboard', 'shot', 'camera', 'composition']],
  ['运镜', ['camera', 'movement', 'shot']],
  ['打光', ['lighting', 'film']],
  ['前端', ['frontend', 'react', 'vue', 'next', 'tailwind', 'css', 'ui']],
  ['界面', ['ui', 'ux', 'design', 'frontend', 'swiftui', 'shadcn']],
  ['设计', ['design', 'figma', 'ui', 'ux', 'canva', 'audit']],
  ['动画', ['animation', 'gsap', 'motion', 'hyperframes']],
  ['液态玻璃', ['liquid-glass', 'glass', 'swiftui']],
  ['苹果', ['macos', 'ios', 'swiftui', 'xcode', 'appkit']],
  ['安卓', ['android', 'emulator', 'jetpack']],
  ['后端', ['backend', 'api', 'database', 'postgres', 'sql', 'node']],
  ['数据库', ['database', 'postgres', 'sql', 'supabase', 'neon', 'drizzle']],
  ['部署', ['deploy', 'vercel', 'netlify', 'cloudflare', 'render', 'docker', 'ci']],
  ['测试', ['test', 'tdd', 'qa', 'playwright', 'e2e', 'verify']],
  ['调试', ['debug', 'diagnos', 'trace', 'memgraph', 'leak']],
  ['内存泄漏', ['leak', 'memgraph', 'memory']],
  ['安全', ['security', 'vulnerability', 'threat', 'audit', 'scan']],
  ['代码审查', ['code-review', 'review', 'quality', 'refactor']],
  ['重构', ['refactor', 'quality', 'clean']],
  ['估值', ['dcf', 'comps', 'valuation', 'financial']],
  ['财报', ['earnings', 'financial', 'guidance', 'model']],
  ['研报', ['research-note', 'initiate', 'tearsheet', 'bull-bear']],
  ['基金', ['fund', 'etf', 'morningstar']],
  ['表格', ['excel', 'spreadsheet', 'sheets', 'model']],
  ['幻灯片', ['presentation', 'slides', 'pptx', 'deck']],
  ['演示', ['presentation', 'slides', 'pptx', 'deck']],
  ['文档', ['document', 'docx', 'pdf', 'word', 'memo']],
  ['笔记', ['notion', 'obsidian', 'knowledge', 'note']],
  ['日程', ['calendar', 'meeting', 'schedule']],
  ['邮件', ['email', 'gmail', 'outlook', 'mail']],
  ['小说', ['novelist', 'writing', 'chinese-novelist']],
  ['写作', ['writing', 'draft', 'memo', 'plain-writing']],
  ['提示词', ['prompt', 'aigc', 'storyboard']],
  ['画图', ['image', 'imagegen', 'diagram', 'visualization']],
  ['图表', ['visualization', 'chart', 'd3', 'gantt', 'dashboard']],
  ['浏览器', ['browser', 'chrome', 'playwright']],
  ['求职', ['jobs', 'interview', 'brighthire']],
  ['闲鱼', ['goofish']],
  ['飞书', ['feishu', 'lark']],
  ['生信', ['ngs', 'rnaseq', 'ensembl', 'uniprot', 'gwas', 'bio']],
  ['蛋白', ['protein', 'pdb', 'uniprot', 'alphafold', 'boltz']],
  ['插件', ['plugin', 'mcp', 'skill', 'customization']],
];

/**
 * Expands a search query into normalized tokens plus mapped English synonyms
 * for any matched Chinese intent phrases.
 */
export function expandSearchTerms(query: string): {
  rawTerms: string[];
  expandedTerms: string[];
} {
  const lower = query.trim().toLowerCase();
  if (!lower) return { rawTerms: [], expandedTerms: [] };

  const rawTerms = lower.split(/\s+/).filter(Boolean);
  const expanded = new Set<string>();

  for (const [zh, enList] of ZH_TO_EN_SYNONYMS) {
    if (lower.includes(zh)) {
      for (const en of enList) expanded.add(en);
    }
  }

  return {
    rawTerms,
    expandedTerms: Array.from(expanded),
  };
}

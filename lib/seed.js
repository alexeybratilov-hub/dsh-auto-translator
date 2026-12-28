/**
 * Curated starting translations for strings that are already known to be
 * visible in DSH after installing Chinese-authored plugins. They are merged
 * into the translation memory as pinned entries (origin "seed") on startup,
 * so the problem is fixed immediately even before Ollama answers, and they
 * survive plugin updates. A user override always wins over a seed.
 */
export const SEED_VERSION = 1

export const SEED_ENTRIES = Object.freeze([
  // dsh-windows-mcp: registered agent preset "windows-computer-use".
  { source: '电脑操控', translation: 'Управление компьютером' },
  { source: 'Windows 桌面操控子智能体', translation: 'Субагент для управления рабочим столом Windows' },
  // dsh-design-studio: registered agent preset "design".
  { source: '设计模式', translation: 'Режим дизайна' },
  {
    source: '做网页、App 界面、小程序、海报、幻灯片、图表（思维导图、路线图、架构图）：标准模式的全部工具，加上设计技能和右侧「设计工作台」实时预览。',
    translation: 'Веб-страницы, интерфейсы приложений, мини-программы, постеры, презентации и диаграммы (интеллект-карты, дорожные карты, архитектурные схемы): все инструменты стандартного режима плюс дизайн-навыки и предпросмотр в реальном времени в «Дизайн-студии» справа.',
  },
  // Frequent generic UI terms used as titles in third-party plugins.
  { source: '设置', translation: 'Настройки' },
  { source: '插件', translation: 'Плагины' },
  { source: '设计工作台', translation: 'Дизайн-студия' },
  { source: '预览', translation: 'Предпросмотр' },
  { source: '导出', translation: 'Экспорт' },
  { source: '导入', translation: 'Импорт' },
  { source: '保存', translation: 'Сохранить' },
  { source: '取消', translation: 'Отмена' },
  { source: '关闭', translation: 'Закрыть' },
  { source: '确定', translation: 'Подтвердить' },
  { source: '刷新', translation: 'Обновить' },
  { source: '复制', translation: 'Копировать' },
  { source: '删除', translation: 'Удалить' },
  { source: '编辑', translation: 'Редактировать' },
  { source: '添加', translation: 'Добавить' },
  { source: '新建', translation: 'Создать' },
  { source: '打开', translation: 'Открыть' },
  { source: '加载中…', translation: 'Загрузка…' },
  { source: '暂无数据', translation: 'Нет данных' },
])

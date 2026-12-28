/**
 * Terminology hints for HY-MT1.5's documented "terminology intervention"
 * prompt. Only terms actually present in the source string are sent, longest
 * phrases first, so the 1.8B model keeps the vocabulary of DSH's Russian UI
 * (плагин, настройки, сессия, предпросмотр …) instead of inventing synonyms.
 */
export const UI_GLOSSARY = Object.freeze([
  { source: '插件安装失败', target: 'ошибка установки плагина' },
  { source: '插件加载失败', target: 'ошибка загрузки плагина' },
  { source: '安装失败', target: 'ошибка установки' },
  { source: '加载失败', target: 'ошибка загрузки' },
  { source: '保存失败', target: 'ошибка сохранения' },
  { source: '连接失败', target: 'ошибка подключения' },
  { source: '更新失败', target: 'ошибка обновления' },
  { source: '操作失败', target: 'ошибка операции' },
  { source: '安装成功', target: 'установка завершена' },
  { source: '保存成功', target: 'сохранено' },
  { source: '加载成功', target: 'загрузка завершена' },
  { source: '正在加载', target: 'загрузка' },
  { source: '未找到', target: 'не найдено' },
  { source: '插件已安装', target: 'плагин установлен' },
  { source: '插件已启用', target: 'плагин включён' },
  { source: '插件已禁用', target: 'плагин отключён' },
  { source: '已安装', target: 'установлен' },
  { source: '已启用', target: 'включён' },
  { source: '已禁用', target: 'отключён' },
  { source: '插件管理', target: 'управление плагинами' },
  { source: '插件列表', target: 'список плагинов' },
  { source: '插件详情', target: 'сведения о плагине' },
  { source: '插件配置', target: 'конфигурация плагина' },
  { source: '插件版本', target: 'версия плагина' },
  { source: '插件作者', target: 'автор плагина' },
  { source: '插件描述', target: 'описание плагина' },
  { source: '插件名称', target: 'название плагина' },
  { source: '插件市场', target: 'магазин плагинов' },
  { source: '搜索插件', target: 'поиск плагинов' },
  { source: '插件设置', target: 'настройки плагина' },
  { source: '保存更改', target: 'сохранить изменения' },
  { source: '设计工作台', target: 'Дизайн-студия' },
  { source: '工作台', target: 'мастерская' },
  { source: '新插件', target: 'новый плагин' },
  { source: '电脑操控', target: 'управление компьютером' },
  { source: '子智能体', target: 'субагент' },
  { source: '智能体', target: 'агент' },
  { source: '工作区', target: 'рабочая область' },
  { source: '工作空间', target: 'рабочая область' },
  { source: '会话', target: 'сессия' },
  { source: '对话', target: 'диалог' },
  { source: '消息', target: 'сообщение' },
  { source: '上下文', target: 'контекст' },
  { source: '预览', target: 'предпросмотр' },
  { source: '设计', target: 'дизайн' },
  { source: '模式', target: 'режим' },
  { source: '预设', target: 'предустановка' },
  { source: '插件', target: 'плагин' },
  { source: '设置', target: 'настройки' },
  { source: '配置', target: 'конфигурация' },
  { source: '选项', target: 'параметры' },
  { source: '模型', target: 'модель' },
  { source: '技能', target: 'навык' },
  { source: '工具', target: 'инструмент' },
  { source: '文件', target: 'файл' },
  { source: '文件夹', target: 'папка' },
  { source: '搜索', target: 'поиск' },
  { source: '查找', target: 'поиск' },
  { source: '保存', target: 'сохранить' },
  { source: '更改', target: 'изменения' },
  { source: '打开', target: 'открыть' },
  { source: '关闭', target: 'закрыть' },
  { source: '取消', target: 'отмена' },
  { source: '确认', target: 'подтвердить' },
  { source: '确定', target: 'подтвердить' },
  { source: '删除', target: 'удалить' },
  { source: '卸载', target: 'удалить' },
  { source: '添加', target: 'добавить' },
  { source: '新建', target: 'создать' },
  { source: '创建', target: 'создать' },
  { source: '编辑', target: 'редактировать' },
  { source: '导出', target: 'экспорт' },
  { source: '导入', target: 'импорт' },
  { source: '上传', target: 'загрузить' },
  { source: '下载', target: 'скачать' },
  { source: '安装', target: 'установить' },
  { source: '启用', target: 'включить' },
  { source: '禁用', target: 'отключить' },
  { source: '刷新', target: 'обновить' },
  { source: '更新', target: 'обновление' },
  { source: '重试', target: 'повторить' },
  { source: '复制', target: 'копировать' },
  { source: '粘贴', target: 'вставить' },
  { source: '重置', target: 'сбросить' },
  { source: '默认', target: 'по умолчанию' },
  { source: '加载中', target: 'загрузка' },
  { source: '失败', target: 'ошибка' },
  { source: '成功', target: 'успешно' },
  { source: '错误', target: 'ошибка' },
  { source: '详情', target: 'подробности' },
  { source: '描述', target: 'описание' },
  { source: '名称', target: 'название' },
  { source: '版本', target: 'версия' },
  { source: '作者', target: 'автор' },
  { source: '列表', target: 'список' },
  { source: '菜单', target: 'меню' },
  { source: '按钮', target: 'кнопка' },
  { source: '窗口', target: 'окно' },
  { source: '鼠标', target: 'мышь' },
  { source: '键盘', target: 'клавиатура' },
  { source: '剪贴板', target: 'буфер обмена' },
  { source: '截图', target: 'снимок экрана' },
  { source: '文档', target: 'документация' },
  { source: '帮助', target: 'справка' },
  { source: '关于', target: 'о плагине' },
  { source: '返回', target: 'назад' },
  { source: '下一步', target: 'далее' },
  { source: '完成', target: 'готово' },
  { source: '更多', target: 'ещё' },
  { source: '停止', target: 'остановить' },
  { source: '发送', target: 'отправить' },
  { source: '生成', target: 'сгенерировать' },
  { source: '检查', target: 'проверить' },
  { source: '实时', target: 'в реальном времени' },
])

/**
 * Pick glossary entries for one source string. Longest phrases win and cover
 * their characters, so «插件设置» is sent as one phrase instead of the
 * separate, less precise «插件» + «设置».
 */
export function glossaryFor(source, limit = 12) {
  const text = String(source ?? '')
  if (!text) return []
  const used = new Array(text.length).fill(false)
  const picked = []
  const ordered = [...UI_GLOSSARY].sort((a, b) => b.source.length - a.source.length)
  for (const entry of ordered) {
    if (picked.length >= limit) break
    let from = 0
    while (from <= text.length - entry.source.length) {
      const at = text.indexOf(entry.source, from)
      if (at < 0) break
      let overlaps = false
      for (let i = at; i < at + entry.source.length; i++) if (used[i]) { overlaps = true; break }
      if (!overlaps) {
        for (let i = at; i < at + entry.source.length; i++) used[i] = true
        if (!picked.some((item) => item.source === entry.source)) picked.push(entry)
        break
      }
      from = at + 1
    }
  }
  return picked.sort((a, b) => text.indexOf(a.source) - text.indexOf(b.source))
}

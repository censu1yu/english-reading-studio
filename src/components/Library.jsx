import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, BookOpen, ChevronDown, ChevronsDownUp, ChevronsUpDown, Download, FileText, Folder, FolderPlus, MoreHorizontal, Pencil, Pin, PinOff, Search, Trash2, Upload, X } from 'lucide-react';
import Modal from './Modal.jsx';

const STORAGE_KEY = 'english-reading-studio.library.v1';
const PAGE_SIZE = 6;
const RESERVED_GROUPS = new Set(['置顶', '最近阅读', '已存档']);
const isPlainObject = value => value !== null && typeof value === 'object'
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const groupKey = label => `group:${label}`;
const articleTitle = article => typeof article.title === 'string' && article.title.trim() ? article.title : '未命名资料';
const errorMessage = error => typeof error?.message === 'string' && error.message ? error.message : '操作失败，请稍后重试。';

function metadata(article) {
  const value = isPlainObject(article.library) ? article.library : {};
  return {
    group: typeof value.group === 'string' ? value.group.trim() : '',
    pinned: value.pinned === true,
    archived: value.archived === true,
    version: Number.isInteger(value.version) && value.version >= 0 ? value.version : 0,
  };
}

function readPreferences() {
  const defaults = { groups: [], closed: Object.create(null) };
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
    if (!isPlainObject(value)) return defaults;
    const groups = Array.isArray(value.groups)
      ? [...new Set(value.groups.filter(name => typeof name === 'string').map(name => name.trim()).filter(Boolean))]
      : [];
    const closed = Object.create(null);
    if (isPlainObject(value.closed)) {
      for (const [key, state] of Object.entries(value.closed)) {
        if (typeof state === 'boolean' && (key.startsWith('group:') || ['pinned', 'recent', 'archived'].includes(key))) closed[key] = state;
      }
    }
    return { groups, closed };
  } catch {
    return defaults;
  }
}

function ArticleMenu({ menu, menuId, actions, onClose }) {
  const ref = useRef(null);
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const rect = menu.trigger.getBoundingClientRect();
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const margin = 8;
    const below = rect.bottom + 5;
    const top = below + height <= window.innerHeight - margin ? below : rect.top - height - 5;
    setPosition({ left: Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)), top: Math.max(margin, Math.min(top, window.innerHeight - height - margin)) });
  }, [menu]);
  useLayoutEffect(() => {
    if (!position) return;
    const items = ref.current.querySelectorAll('[role="menuitem"]');
    (menu.last ? items[items.length - 1] : items[0])?.focus({ preventScroll: true });
  }, [position, menu]);

  useEffect(() => {
    const outside = event => {
      if (!ref.current?.contains(event.target) && !menu.trigger.contains(event.target)) onClose();
    };
    const keydown = event => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const scroll = event => {
      if (!ref.current?.contains(event.target)) onClose();
    };
    const focusout = event => {
      if (!ref.current?.contains(event.target) && !menu.trigger.contains(event.target)) onClose(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', keydown);
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('focusin', focusout);
    window.addEventListener('resize', onClose);
    window.visualViewport?.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('focusin', focusout);
      window.removeEventListener('resize', onClose);
      window.visualViewport?.removeEventListener('resize', onClose);
    };
  }, [menu, onClose]);

  return createPortal(
    <div ref={ref} id={menuId} role="menu" aria-label={`${articleTitle(menu.article)}的操作`} className="reading-library-menu"
      style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? 'visible' : 'hidden' }}
      onKeyDown={event => {
        if (event.key === 'Tab') {
          onClose();
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = [...ref.current.querySelectorAll('[role="menuitem"]')];
        const index = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}>
      {actions.map(({ label, Icon, run, separator, danger }, index) => <React.Fragment key={label}>
        {separator && <div className="reading-library-menu-separator" role="separator" />}
        <button type="button" role="menuitem" tabIndex={index === 0 ? 0 : -1}
          className={`reading-library-menu-item${danger ? ' reading-library-danger' : ''}`} onClick={run}>
          <Icon size={15} aria-hidden="true" /><span>{label}</span>
        </button>
      </React.Fragment>)}
    </div>, document.body,
  );
}

// Article order is owned by App; metadata defaults are read-only for legacy records.
export default function Library({ articles = [], activeId, collapsed = false, loading = false, onOpen, onUpdate, onDelete, onBackup, onRestore }) {
  const id = useId();
  const [preferences, setPreferences] = useState(readPreferences);
  const [search, setSearch] = useState('');
  const [limits, setLimits] = useState(() => Object.create(null));
  const [menu, setMenu] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [value, setValue] = useState('');
  const [newGroup, setNewGroup] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true);
  const navRef = useRef(null);
  const hadDialog = useRef(false);
  const menuRef = useRef(null);
  menuRef.current = menu;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
      setStorageError('');
    } catch {
      setStorageError('浏览器无法保存分组与折叠偏好；当前会话仍可使用。');
    }
  }, [preferences]);

  const records = useMemo(() => articles.map(article => ({ article, library: metadata(article) })), [articles]);
  const groupNames = useMemo(() => [...new Set([
    ...preferences.groups, ...records.map(record => record.library.group).filter(Boolean),
  ])], [preferences.groups, records]);
  useEffect(() => {
    // Keep server-backed custom groups even after their last article is moved/deleted.
    setPreferences(previous => {
      const missing = groupNames.filter(name => !previous.groups.includes(name));
      return missing.length ? { ...previous, groups: [...previous.groups, ...missing] } : previous;
    });
  }, [groupNames]);
  const sections = useMemo(() => {
    const pinned = { key: 'pinned', label: '置顶', Icon: Pin, entries: [] };
    const recent = { key: 'recent', label: '最近阅读', Icon: BookOpen, entries: [] };
    const archived = { key: 'archived', label: '已存档', Icon: Archive, entries: [] };
    const named = new Map(groupNames.map(name => [name, { key: groupKey(name), label: name, Icon: Folder, entries: [] }]));
    for (const record of records) {
      if (record.library.archived) archived.entries.push(record);
      else if (record.library.pinned) pinned.entries.push(record);
      else if (record.library.group) named.get(record.library.group).entries.push(record);
      else recent.entries.push(record);
    }
    return [pinned, recent, ...named.values(), archived];
  }, [records, groupNames]);
  const query = search.trim().toLocaleLowerCase();
  const matches = record => `${articleTitle(record.article)} ${record.article.level || ''} ${record.library.group} ${record.library.archived ? '已存档' : ''}`.toLocaleLowerCase().includes(query);
  const resultCount = records.filter(matches).length;
  const isClosed = key => preferences.closed[key] ?? (key === 'archived');
  const allClosed = sections.every(section => isClosed(section.key));

  const closeMenu = useCallback((restoreFocus = true) => {
    const trigger = menuRef.current?.trigger;
    menuRef.current = null;
    setMenu(null);
    if (restoreFocus && trigger?.isConnected && !trigger.closest('[hidden]')) trigger.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (collapsed || loading || (menu && !articles.some(article => article.id === menu.article.id))) closeMenu(false);
  }, [collapsed, loading, articles, menu, closeMenu]);

  useEffect(() => {
    if (hadDialog.current && !dialog && !collapsed && document.activeElement === document.body) {
      navRef.current?.querySelector('button:not([disabled])')?.focus({ preventScroll: true });
    }
    hadDialog.current = Boolean(dialog);
  }, [dialog, collapsed]);

  function openDialog(type, article) {
    closeMenu();
    setValue(type === 'rename' ? articleTitle(article) : type === 'move' ? `existing:${metadata(article).group}` : '');
    setNewGroup('');
    setDialogError('');
    setDialog({ type, article });
  }
  function closeDialog() {
    if (pending.current) return;
    setDialog(null);
    setDialogError('');
  }
  function rememberGroup(name) {
    if (!name) return;
    setPreferences(previous => ({
      groups: [...new Set([...previous.groups, name])],
      closed: { ...previous.closed, [groupKey(name)]: false },
    }));
  }
  function validateGroup(name) {
    if (!name) throw new Error('请输入分组名称。');
    if (name.length > 80) throw new Error('分组名称不能超过 80 个字符。');
    if (RESERVED_GROUPS.has(name)) throw new Error('此名称用于系统分区，请换一个分组名称。');
  }
  async function perform(task, inDialog = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    if (inDialog) setDialogError('');
    else setError('');
    try {
      await task();
      if (mounted.current && inDialog) setDialog(null);
    } catch (cause) {
      if (mounted.current) (inDialog ? setDialogError : setError)(errorMessage(cause));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function update(article, patch) {
    if (typeof onUpdate !== 'function') throw new Error('资料库更新尚未接入。');
    return onUpdate(article, patch);
  }
  function quickUpdate(article, patch) {
    closeMenu();
    void perform(() => update(article, patch));
  }
  function submit(event) {
    event.preventDefault();
    if (pending.current) return;
    void perform(async () => {
      if (dialog.type === 'new') {
        const name = value.trim();
        validateGroup(name);
        if (groupNames.includes(name)) throw new Error('此分组已存在。');
        rememberGroup(name);
        return;
      }
      // Use the freshest server record/version; never optimistically remove an article.
      const article = articles.find(item => item.id === dialog.article.id);
      if (!article) throw new Error('这份资料已不存在，请关闭弹窗并刷新列表。');
      if (dialog.type === 'rename') {
        const title = value.trim();
        if (!title) throw new Error('请输入资料名称。');
        await update(article, { title });
      } else if (dialog.type === 'move') {
        const group = value === 'new' ? newGroup.trim() : value.slice(9);
        if (value === 'new') validateGroup(group);
        await update(article, { group });
        rememberGroup(group);
      } else if (dialog.type === 'delete') {
        if (typeof onDelete !== 'function') throw new Error('资料删除尚未接入。');
        await onDelete(article);
      }
    }, true);
  }
  const menuArticle = menu && articles.find(article => article.id === menu.article.id);
  const menuMetadata = menuArticle ? metadata(menuArticle) : null;
  const actions = menuArticle ? [
    { label: menuMetadata.pinned ? '取消置顶' : '置顶', Icon: menuMetadata.pinned ? PinOff : Pin, run: () => quickUpdate(menuArticle, { pinned: !menuMetadata.pinned }) },
    { label: '重命名', Icon: Pencil, run: () => openDialog('rename', menuArticle), separator: true },
    { label: '移动到分组', Icon: Folder, run: () => openDialog('move', menuArticle) },
    { label: menuMetadata.archived ? '取消存档' : '存档', Icon: menuMetadata.archived ? ArchiveRestore : Archive, run: () => quickUpdate(menuArticle, { archived: !menuMetadata.archived }), separator: true },
    { label: '永久删除', Icon: Trash2, run: () => openDialog('delete', menuArticle), separator: true, danger: true },
  ] : [];
  const dialogTitles = { new: '新建分组', rename: '重命名资料', move: '移动到分组', delete: '永久删除资料？' };

  return <>
    <nav id="reading-library" className="library-nav reading-library" aria-label="阅读资料库" hidden={collapsed} ref={navRef} aria-busy={loading || busy}>
      <header className="reading-library-header">
        <div className="reading-library-label"><BookOpen size={15} aria-hidden="true" /><span>阅读资料库</span><small>{articles.length}</small></div>
        <div className="reading-library-tools">
          <button type="button" className="reading-library-icon-button" aria-label="新建分组" title="新建分组" disabled={busy || loading} onClick={() => openDialog('new')}><FolderPlus size={15} aria-hidden="true" /></button>
          <button type="button" className="reading-library-icon-button" aria-label={allClosed ? '展开全部分组' : '折叠全部分组'} title={allClosed ? '展开全部分组' : '折叠全部分组'} disabled={Boolean(query)} onClick={() => {
            closeMenu();
            setPreferences(previous => ({ ...previous, closed: { ...previous.closed, ...Object.fromEntries(sections.map(section => [section.key, !allClosed])) } }));
          }}>{allClosed ? <ChevronsUpDown size={15} aria-hidden="true" /> : <ChevronsDownUp size={15} aria-hidden="true" />}</button>
        </div>
      </header>
      <label className="reading-library-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="搜索全部阅读资料（含已存档）" placeholder="搜索资料…" value={search} onChange={event => { closeMenu(); setSearch(event.target.value); }} />{search && <button type="button" className="reading-library-icon-button" aria-label="清除搜索" onClick={() => setSearch('')}><X size={13} aria-hidden="true" /></button>}</label>
      {error && <div className="reading-library-error" role="alert"><span>{error}</span><button type="button" className="reading-library-icon-button" aria-label="关闭错误提示" onClick={() => setError('')}><X size={13} aria-hidden="true" /></button></div>}
      {busy && !dialog && <p className="reading-library-status" role="status">正在保存，请稍候…</p>}
      <div className="reading-library-groups">
        {loading && <p className="reading-library-empty" role="status">正在加载阅读资料…</p>}
        {query && <p className="reading-library-status" role="status">找到 {resultCount} 份资料 · 含已存档</p>}
        {!loading && !articles.length && !query && <p className="reading-library-empty">还没有阅读资料。导入一篇文章，开始积累。</p>}
        {!loading && query && !resultCount && <p className="reading-library-empty">没有匹配的资料，试试其他标题、级别或分组名称。</p>}
        {sections.map((section, sectionIndex) => {
          const entries = query ? section.entries.filter(matches) : section.entries;
          if (query && !entries.length) return null;
          const closed = !query && isClosed(section.key);
          const limit = limits[section.key] ?? PAGE_SIZE;
          const visible = query ? entries : entries.slice(0, limit);
          const contentId = `${id}-group-${sectionIndex}`;
          return <section className="reading-library-group" key={section.key}>
            <h3><button type="button" className="reading-library-group-toggle" aria-expanded={!closed} aria-controls={contentId} disabled={Boolean(query)} onClick={() => {
              closeMenu();
              setPreferences(previous => ({ ...previous, closed: { ...previous.closed, [section.key]: !closed } }));
            }}><ChevronDown size={12} className={closed ? 'reading-library-chevron-closed' : ''} aria-hidden="true" /><section.Icon size={13} aria-hidden="true" /><span>{section.label}</span><small>{entries.length}</small></button></h3>
            <div id={contentId} hidden={closed}>
              {!entries.length && <p className="reading-library-group-empty">{section.key === 'pinned' ? '常读资料可在菜单中置顶' : section.key === 'archived' ? '存档的资料会保留全部内容' : section.key === 'recent' ? '未分组的资料会显示在这里' : '暂无资料，可通过资料菜单移入'}</p>}
              <ul className="reading-library-list">
                {visible.map(({ article, library }) => <li className={`reading-library-row${article.id === activeId ? ' reading-library-row-active' : ''}`} key={article.id}>
                  <button type="button" className="reading-library-open" aria-current={article.id === activeId ? 'page' : undefined} title={articleTitle(article)} onClick={() => { closeMenu(); onOpen?.(article); }}>
                    <FileText size={14} aria-hidden="true" /><span className="reading-library-row-copy"><strong>{articleTitle(article)}</strong><small>{article.level || '未分级'} · {Array.isArray(article.passages) ? article.passages.length : 0} 篇{library.group && (section.key === 'pinned' || section.key === 'archived') ? ` · ${library.group}` : ''}</small></span>
                  </button>
                  <button type="button" className="reading-library-row-menu" aria-label={`${articleTitle(article)}的更多操作`} aria-haspopup="menu" aria-expanded={menu?.article.id === article.id} aria-controls={menu?.article.id === article.id ? `${id}-menu` : undefined} disabled={busy || loading} onClick={event => {
                    if (menu?.article.id === article.id) closeMenu();
                    else setMenu({ article, trigger: event.currentTarget });
                  }} onKeyDown={event => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      setMenu({ article, trigger: event.currentTarget, last: event.key === 'ArrowUp' });
                    }
                  }}><MoreHorizontal size={17} aria-hidden="true" /></button>
                </li>)}
              </ul>
              {!query && entries.length > PAGE_SIZE && <button type="button" className="reading-library-show-more" onClick={() => { closeMenu(); setLimits(previous => ({ ...previous, [section.key]: limit >= entries.length ? PAGE_SIZE : limit + PAGE_SIZE })); }}>{limit >= entries.length ? '收起列表' : `显示更多（剩余 ${entries.length - visible.length}）`}</button>}
            </div>
          </section>;
        })}
      </div>
      <footer className="reading-library-footer">
        <button type="button" disabled={busy || loading || !onBackup} onClick={() => { closeMenu(); void perform(() => onBackup()); }}><Download size={14} aria-hidden="true" />备份资料</button>
        <button type="button" disabled={busy || loading || !onRestore} onClick={() => { closeMenu(); void perform(() => onRestore()); }}><Upload size={14} aria-hidden="true" />恢复备份</button>
        {storageError && <p className="reading-library-storage-warning" role="status">{storageError}</p>}
      </footer>
    </nav>
    {menu && menuArticle && !collapsed && !loading && <ArticleMenu menu={menu} menuId={`${id}-menu`} actions={actions} onClose={closeMenu} />}
    {dialog && <Modal title={dialogTitles[dialog.type]} subtitle={dialog.type === 'delete' ? '此操作不可撤销。建议优先存档，保留学习记录。' : undefined} onClose={closeDialog} footer={<>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeDialog}>取消</button>
      {dialog.type === 'delete' && !metadata(dialog.article).archived && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void perform(() => {
        const article = articles.find(item => item.id === dialog.article.id);
        if (!article) throw new Error('这份资料已不存在。');
        return update(article, { archived: true });
      }, true)}>改为存档</button>}
      <button type="submit" form={`${id}-form`} className={`btn ${dialog.type === 'delete' ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>{busy ? '正在提交…' : dialog.type === 'delete' ? '永久删除' : dialog.type === 'new' ? '创建分组' : '保存'}</button>
    </>}>
      <form id={`${id}-form`} className="reading-library-dialog" onSubmit={submit} aria-busy={busy} aria-describedby={dialogError ? `${id}-dialog-error` : undefined}>
        {dialog.type === 'delete' ? <div className="reading-library-delete-warning"><p>确定永久删除「{articleTitle(dialog.article)}」吗？</p><p>将永久删除原文、教师与学生两种笔记身份下的全部笔记（含词汇词组与长难句）、所有标注及答题答案，无法恢复。</p><p>如果只是暂时不读，请选择存档；取消存档后会自动回到原分组。</p></div> : dialog.type === 'move' ? <>
          <label htmlFor={`${id}-destination`}>目标分组</label>
          <select id={`${id}-destination`} disabled={busy} value={value} onChange={event => setValue(event.target.value)}>
            <option value="existing:">最近阅读（不分组）</option>
            {groupNames.map(name => <option key={name} value={`existing:${name}`}>{name}</option>)}
            <option value="new">新建分组…</option>
          </select>
          {value === 'new' && <><label htmlFor={`${id}-new-group`}>新分组名称</label><input id={`${id}-new-group`} value={newGroup} maxLength={80} disabled={busy} onChange={event => setNewGroup(event.target.value)} placeholder="例如：每日精读" /></>}
          <p className="reading-library-dialog-hint">置顶资料仍只显示在置顶区；已存档资料会在恢复后回到所选分组。</p>
        </> : <><label htmlFor={`${id}-name`}>{dialog.type === 'new' ? '分组名称' : '资料名称'}</label><input id={`${id}-name`} value={value} maxLength={dialog.type === 'new' ? 80 : undefined} disabled={busy} onChange={event => setValue(event.target.value)} placeholder={dialog.type === 'new' ? '例如：每日精读' : '输入资料名称'} /></>}
        {dialogError && <p id={`${id}-dialog-error`} className="reading-library-dialog-error" role="alert">{dialogError}</p>}
        {busy && <p className="reading-library-dialog-hint" role="status">正在提交，请勿关闭弹窗。</p>}
      </form>
    </Modal>}
  </>;
}

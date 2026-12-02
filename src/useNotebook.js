import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { createNotebookController } from './notebook-controller.js';

export default function useNotebook(articleId, actor) {
  const [state, setState] = useState({ notebook: null, status: 'loading', error: '' });
  const controllerRef = useRef(null), timer = useRef(null);
  if (!controllerRef.current) controllerRef.current = createNotebookController({ request: api, onChange: setState });
  const controller = controllerRef.current;

  useLayoutEffect(() => {
    controller.setContext(articleId, actor).catch(() => {
      // The controller publishes current-session errors; obsolete generations
      // reject without touching the new session.
    });
    return () => { clearTimeout(timer.current); controller.deactivate(); };
  }, [articleId, actor, controller]);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    return controller.flush();
  }, [controller]);
  const update = useCallback(change => controller.update(change), [controller]);
  const reload = useCallback(() => {
    const discard = controller.isDirty();
    if (discard && !window.confirm('重新加载会丢弃本窗口尚未保存的修改。建议先下载本窗口记录，再继续。确定重新加载吗？')) return Promise.resolve();
    clearTimeout(timer.current);
    return controller.reload({ discard });
  }, [controller]);

  useEffect(() => {
    if (state.status !== 'pending' || !state.notebook) return;
    timer.current = setTimeout(() => flush().catch(() => {
      // Failure remains visible as status=error; no background retry loop.
    }), 500);
    return () => clearTimeout(timer.current);
  }, [state.notebook, state.status, flush]);

  useEffect(() => {
    const handler = e => { if (controller.isDirty()) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [controller]);

  return { ...state, update, flush, reload };
}

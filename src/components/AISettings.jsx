import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, KeyRound, Loader2, Save, Trash2 } from 'lucide-react';
import Modal from './Modal.jsx';

async function requestStatus(method = 'GET', body, signal, endpoint) {
  const response = await fetch(endpoint || (method === 'GET' ? '/api/ai/status' : '/api/ai/config'), {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
    cache: 'no-store',
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error?.message || (typeof data?.error === 'string' ? data.error : null) || data?.message;
    throw new Error(detail || `请求失败（${response.status}），请稍后重试。`);
  }
  if (!data || typeof data !== 'object') throw new Error('服务返回了无法识别的配置状态。');
  return data;
}

function validateUrl(value) {
  let url;
  try { url = new URL(value); } catch { return '请输入完整的服务地址，例如 https://api.openai.com/v1。'; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return '服务地址必须使用 HTTPS；本机 Ollama 可使用 HTTP。';
  if (url.username || url.password || url.search || url.hash) return '服务地址不能包含账号、密码、查询参数或锚点。';
  if (!url.pathname || url.pathname === '/') return '请填写完整的兼容接口路径，例如 /v1 或 Friday 的 /v1/openai/native。';
  return '';
}

export default function AISettings({ onClose, onSaved }) {
  const id = useId();
  const [status, setStatus] = useState(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const mounted = useRef(true);
  const actionRef = useRef(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    requestStatus('GET', undefined, controller.signal).then((data) => {
      setStatus(data);
      setBaseUrl(data.baseUrl || '');
      setModel(data.model || '');
    }).catch((cause) => {
      if (cause.name !== 'AbortError') setError(cause.message || '无法读取配置，请检查本地服务。');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [attempt]);

  const apply = async (method) => {
    if (actionRef.current || loading || !status) return;
    setSuccess('');
    setError('');
    if (method === 'POST') {
      const invalidUrl = validateUrl(baseUrl.trim());
      if (invalidUrl) { setError(invalidUrl); return; }
      if (!model.trim()) { setError('请填写模型名称。'); return; }
    }
    actionRef.current = true;
    setBusy(true);
    try {
      const data = await requestStatus(method, method === 'POST' ? { baseUrl: baseUrl.trim().replace(/\/$/, ''), model: model.trim(), apiKey: apiKey.trim() } : undefined);
      // A config mutation may return only an acknowledgement; read the actual new status.
      const nextStatus = typeof data.configured === 'boolean' ? data : await requestStatus();
      if (!mounted.current) return;
      setApiKey('');
      setStatus(nextStatus);
      setBaseUrl(nextStatus.baseUrl || '');
      setModel(nextStatus.model || '');
      setSuccess(method === 'DELETE' ? '本次进程的配置已清除；重启后会重新读取启动配置。' : '配置已保存，可点击测试连接确认模型可用。');
      onSaved?.(nextStatus);
    } catch (cause) {
      if (mounted.current) setError(cause.message || '操作失败，请检查本地服务和配置后重试。');
    } finally {
      actionRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const testConnection = async () => {
    if (actionRef.current || !status?.configured) return;
    actionRef.current = true; setBusy(true); setError(''); setSuccess('');
    try {
      const next = await requestStatus('POST', {}, undefined, '/api/ai/test');
      if (!mounted.current) return;
      setStatus(next); setSuccess(`连接成功 · ${next.model}`); onSaved?.(next);
    } catch (cause) {
      if (mounted.current) { setError(cause.message); setStatus(current => ({ ...current, connection: 'failed' })); }
    } finally { actionRef.current = false; if (mounted.current) setBusy(false); }
  };

  return (
    <Modal title="AI 服务设置" subtitle="支持 Friday 与 OpenAI 兼容服务" onClose={onClose} footer={
      <>
        <button type="button" className="btn btn-danger" disabled={busy || loading || !status?.configured} onClick={() => apply('DELETE')}><Trash2 size={16} aria-hidden="true" />清除配置</button>
        <button type="button" className="btn btn-secondary" disabled={busy || loading || !status?.configured} onClick={testConnection}>测试连接</button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>关闭</button>
        <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy || loading || !status}>{busy ? <Loader2 size={16} aria-hidden="true" /> : <Save size={16} aria-hidden="true" />}保存配置</button>
      </>
    }>
      <form id={`${id}-form`} className="ai-settings" aria-busy={loading || busy} onSubmit={(event) => { event.preventDefault(); apply('POST'); }}>
        <div className="notice notice-warning">
          <p>仅在你点击 AI 功能时，选中内容和相关原文才会发送到此服务。请确认服务提供方可信。</p>
          <p>{status?.source === 'friday-file' ? '已复用本机 Friday 配置文件，重启后自动读取。AppId 仅在后端内存中使用，不会返回浏览器。' : '此处手动保存仅对当前服务进程有效。启动配置可通过本机 .env 指定，密钥不会写入浏览器存储。'}</p>
        </div>
        {loading && <p className="muted" role="status">正在读取服务配置…</p>}
        {!loading && status && <p className="muted"><KeyRound size={16} aria-hidden="true" />{status.configured ? `${status.source === 'friday-file' ? '已复用 Friday 配置' : '已配置 AI 服务'} · ${status.connection === 'connected' ? '连接已验证' : status.connection === 'failed' ? '连接失败，请重试' : '尚未测试连接'}` : '当前尚未配置 AI 服务'}</p>}
        {error && <div className="notice notice-warning" role="alert">{error}{!status && !loading && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAttempt((value) => value + 1)}>重新读取</button>}</div>}
        {success && <div className="notice notice-success" role="status"><Check size={16} aria-hidden="true" />{success}</div>}
        <label className="field" htmlFor={`${id}-url`}><span className="field-label">服务地址</span><input id={`${id}-url`} className="input" type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" disabled={loading || busy || !status} required /><span className="muted">Friday 使用 https://aigc.sankuai.com/v1/openai/native；也支持完整 /chat/completions 地址。本机 Ollama 可填 http://localhost:11434/v1。</span></label>
        <label className="field" htmlFor={`${id}-model`}><span className="field-label">模型名称</span><input id={`${id}-model`} className="input" value={model} onChange={(event) => setModel(event.target.value)} placeholder="填写服务提供方的模型名称" disabled={loading || busy || !status} required /></label>
        <label className="field" htmlFor={`${id}-key`}><span className="field-label">API 密钥 / Friday AppId</span><input id={`${id}-key`} className="input" type="password" autoComplete="new-password" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={status?.configured ? '留空保留同一服务的现有凭据' : '填写 Friday AppId；本机无鉴权服务可留空'} disabled={loading || busy || !status} /><span className="muted">密钥仅保留在当前输入框内存，保存成功后立即清空。同一地址留空可保留已有凭据；更换远程地址需要重新填写。</span></label>
      </form>
    </Modal>
  );
}

// Windows の Job Object。run() が起こした子を、親子関係が切れても停止できるようにする。
// KILL_ON_JOB_CLOSE は付けない: シェルが普通に終わった後に残したプロセス（dev サーバーなど）を、ハンドルを閉じても止めない。
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const apis = new WeakMap();
const loadFailures = new WeakSet();
const JOB_OBJECT_ALL_ACCESS = 0x1F001F;
const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_TERMINATE = 0x0001;

const loadKoffi = () => require('koffi');

function apiFor(load = loadKoffi) {
  if (loadFailures.has(load)) return null;
  let koffi;
  try { koffi = load(); } catch { loadFailures.add(load); return null; }
  if (!koffi || typeof koffi.load !== 'function') return null;
  if (apis.has(koffi)) return apis.get(koffi);
  try {
    const k32 = koffi.load('kernel32.dll');
    const table = {
      CreateJobObjectW: k32.func('void* __stdcall CreateJobObjectW(void* attrs, const char16_t* name)'),
      OpenJobObjectW: k32.func('void* __stdcall OpenJobObjectW(uint32 access, int inherit, const char16_t* name)'),
      OpenProcess: k32.func('void* __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)'),
      AssignProcessToJobObject: k32.func('int __stdcall AssignProcessToJobObject(void* job, void* proc)'),
      TerminateJobObject: k32.func('int __stdcall TerminateJobObject(void* job, uint32 exitCode)'),
      CloseHandle: k32.func('int __stdcall CloseHandle(void* handle)'),
      GetLastError: k32.func('uint32 __stdcall GetLastError()'),
    };
    apis.set(koffi, table);
    return table;
  } catch {
    apis.set(koffi, null);
    return null;
  }
}

function jobObject(handle, name, api) {
  let closed = false;
  return {
    name,
    assignPid(pid) {
      if (closed || !Number.isInteger(pid) || pid <= 0) return { ok: false, error: null };
      const proc = api.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
      if (!proc) return { ok: false, error: api.GetLastError() };
      const ok = api.AssignProcessToJobObject(handle, proc);
      const error = ok ? null : api.GetLastError();
      api.CloseHandle(proc);
      return { ok: Boolean(ok), error };
    },
    terminate(exitCode = 1) {
      if (closed) return { ok: false, error: null };
      const ok = api.TerminateJobObject(handle, exitCode);
      return { ok: Boolean(ok), error: ok ? null : api.GetLastError() };
    },
    close() {
      if (closed) return;
      closed = true;
      try { api.CloseHandle(handle); } catch { /* 済み */ }
    },
  };
}

/** 新しい Job を作る。使えなければ null（呼び出し側は taskkill に戻す） */
export function createWindowsJob({ load = loadKoffi, platform = process.platform } = {}) {
  if (platform !== 'win32') return null;
  const api = apiFor(load);
  if (!api) return null;
  const name = `pleiad-run-${process.pid}-${crypto.randomUUID()}`;
  const handle = api.CreateJobObjectW(null, name);
  if (!handle) return null;
  return jobObject(handle, name, api);
}

/** 名前で作られた Job を開く（起動専用プロセスが子を入れる側）。使えなければ null */
export function openWindowsJob(name, { load = loadKoffi, platform = process.platform } = {}) {
  if (platform !== 'win32' || typeof name !== 'string' || !name) return null;
  const api = apiFor(load);
  if (!api) return null;
  const handle = api.OpenJobObjectW(JOB_OBJECT_ALL_ACCESS, 0, name);
  if (!handle) return null;
  return jobObject(handle, name, api);
}

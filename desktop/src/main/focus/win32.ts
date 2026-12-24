/** The four Windows calls Focus needs. Loaded only on Windows. */
import koffi from 'koffi';

export interface Desktop {
  front(): { handle: number; program: string; title: string } | null;
  minimise(handle: number): void;
}

export function openDesktop(): Desktop {
  const user = koffi.load('user32.dll');
  const kernel = koffi.load('kernel32.dll');
  const GetForegroundWindow = user.func('intptr_t __stdcall GetForegroundWindow()');
  const GetWindowThreadProcessId = user.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t, _Out_ uint32_t *)');
  const GetWindowTextW = user.func('int __stdcall GetWindowTextW(intptr_t, _Out_ uint16_t *, int)');
  const ShowWindowAsync = user.func('bool __stdcall ShowWindowAsync(intptr_t, int)');
  const OpenProcess = kernel.func('intptr_t __stdcall OpenProcess(uint32_t, bool, uint32_t)');
  const QueryFullProcessImageNameW = kernel.func('bool __stdcall QueryFullProcessImageNameW(intptr_t, uint32_t, _Out_ uint16_t *, _Inout_ uint32_t *)');
  const CloseHandle = kernel.func('bool __stdcall CloseHandle(intptr_t)');
  const text = (buffer: Uint16Array, length: number) => String.fromCharCode(...buffer.subarray(0, length));

  return {
    front() {
      const handle = Number(GetForegroundWindow());
      if (!handle) return null;
      const pid = [0];
      GetWindowThreadProcessId(handle, pid);
      if (!pid[0]) return null;
      const process = Number(OpenProcess(0x1000, false, pid[0])); // Name lookup only.
      let program = '';
      if (process) {
        const name = new Uint16Array(1024), size = [name.length];
        if (QueryFullProcessImageNameW(process, 0, name, size)) program = text(name, size[0]);
        CloseHandle(process);
      }
      const title = new Uint16Array(512);
      return { handle, program, title: text(title, GetWindowTextW(handle, title, title.length)) };
    },
    minimise(handle) { ShowWindowAsync(handle, 6); },
  };
}

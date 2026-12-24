import { contextBridge } from 'electron';

import { call, on } from './link.ts';

contextBridge.exposeInMainWorld('desk', { call, onDo: (run: (id: number, op: string, arg: unknown) => void) => { on('do', run); } });

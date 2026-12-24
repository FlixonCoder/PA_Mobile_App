import { contextBridge } from 'electron';

import type { OverlayView } from '../shared/types.ts';
import { on, send } from './link.ts';

contextBridge.exposeInMainWorld('desk', { send, onView: (run: (view: OverlayView) => void) => { on('view', run); } });

import { SidecarApp, Response } from 'sidecar_sdk';
import { registerTasksRoutes } from './routes.mjs';

export function createSidecarApp(options = {}) {
  const app = new SidecarApp();
  const helpers = registerTasksRoutes(app, { ...options, Response });
  return {
    app,
    run() {
      const result = app.run();
      options.onStart?.(app, helpers);
      return result;
    },
  };
}

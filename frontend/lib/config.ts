// Single source for backend URLs so REST (join validation) and websocket
// (play page) can never point at different hosts in a deployment.
export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

export const WS_URL = process.env.NEXT_PUBLIC_WS_URL || API_BASE.replace(/^http/, 'ws');
import { NextResponse } from 'next/server';

const STARTED_AT = Date.now();
const VERSION = '2.0.0';
const BACKEND_PROBE_TIMEOUT_MS = 2000;

interface BackendProbeResult {
  status: 'healthy' | 'unhealthy' | 'configured' | 'unconfigured';
  latency_ms?: number;
  status_code?: number;
  error_type?: string;
}

async function probeBackend(backendUrl: string | undefined): Promise<BackendProbeResult> {
  const trimmed = backendUrl?.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    return { status: 'unconfigured' };
  }
  const base = trimmed.replace(/\/+$/, '');
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BACKEND_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    return {
      status: res.ok ? 'healthy' : 'unhealthy',
      status_code: res.status,
      latency_ms: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 'unhealthy',
      latency_ms: Date.now() - started,
      error_type: error instanceof Error ? error.constructor.name : typeof error,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const deep = url.searchParams.get('deep') === '1';
  const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || process.env.NEXT_PUBLIC_API_URL;
  const supabaseConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );

  const backend: BackendProbeResult = deep
    ? await probeBackend(backendUrl)
    : { status: backendUrl && /^https?:\/\//i.test(backendUrl) ? 'configured' : 'unconfigured' };

  return NextResponse.json(
    {
      status: 'healthy',
      service: 'frontend',
      message: 'RecruitAI frontend server is operational.',
      timestamp: new Date().toISOString(),
      uptime_seconds: Math.round((Date.now() - STARTED_AT) / 10) / 100,
      version: VERSION,
      services: {
        frontend: { status: 'healthy' },
        backend,
        supabase: { status: supabaseConfigured ? 'configured' : 'unconfigured' },
      },
    },
    { status: 200 },
  );
}

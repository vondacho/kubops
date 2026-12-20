import { createApp } from './app.js';
import { KubernetesCluster } from './cluster.js';
import { DemoCluster } from './demo-cluster.js';
import { loadConfig } from './config.js';
import { Journal } from './journal.js';
import { PrometheusHistory, type MetricsHistory } from './metrics.js';

const cfg = loadConfig();
const journal = new Journal(cfg.journalFile);
const demo = process.env.KUBOPS_DEMO === 'true' ? new DemoCluster(cfg.namespaces) : undefined;
const cluster = demo ?? new KubernetesCluster();
const history: MetricsHistory | undefined = demo ?? (cfg.prometheusUrl ? new PrometheusHistory(cfg.prometheusUrl, cfg.prometheusTokenFile) : undefined);
const app = createApp(cfg, cluster, journal, history);

const server = app.listen(cfg.port, () => {
  console.log(
    JSON.stringify({
      msg: 'kubops listening',
      port: cfg.port,
      namespace: cfg.namespace,
      namespaces: cfg.namespaces,
      journal: cfg.journalFile,
      auth: cfg.tokens.size > 0 ? 'token' : `header:${cfg.userHeader}`,
      execAllowlist: cfg.execAllowlist.length,
      history: demo ? 'demo' : cfg.prometheusUrl ? 'prometheus' : 'off',
    }),
  );
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => server.close(() => process.exit(0)));
}

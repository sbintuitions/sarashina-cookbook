import React, { useState } from 'react';
import type { PluginConfigPageProps, PluginMeta } from '@grafana/data';
import { getBackendSrv, locationService } from '@grafana/runtime';
import { Button, Field, Input, SecretInput } from '@grafana/ui';

type Settings = { prometheusUrl?: string; prometheusDatasourceUid?: string; sarashinaEndpoint?: string; model?: string };

export function AppConfig({ plugin }: PluginConfigPageProps<PluginMeta<Settings>>) {
  const { meta } = plugin;
  const [settings, setSettings] = useState<Settings>(meta.jsonData ?? {});
  const [secret, setSecret] = useState('');
  const [configured, setConfigured] = useState(Boolean(meta.secureJsonFields?.sarashinaApiKey));
  const [resetRequested, setResetRequested] = useState(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const secureJsonData = secret
      ? { sarashinaApiKey: secret }
      : resetRequested ? { sarashinaApiKey: '' } : {};
    await getBackendSrv().post(`/api/plugins/${meta.id}/settings`, {
      enabled: true,
      pinned: meta.pinned,
      jsonData: settings,
      secureJsonData,
    });
    locationService.reload();
  };

  return <form onSubmit={save}>
    <Field label="Prometheus URL">
      <Input id="prometheus-url" aria-label="Prometheus URL" width={60} value={settings.prometheusUrl ?? ''}
        onChange={(event) => setSettings({ ...settings, prometheusUrl: event.currentTarget.value })} />
    </Field>
    <Field label="Prometheus datasource UID">
      <Input id="prometheus-datasource-uid" aria-label="Prometheus datasource UID" width={60} value={settings.prometheusDatasourceUid ?? ''}
        onChange={(event) => setSettings({ ...settings, prometheusDatasourceUid: event.currentTarget.value })} />
    </Field>
    <Field label="Sarashina endpoint">
      <Input id="backend-endpoint" aria-label="Sarashina endpoint" width={60} value={settings.sarashinaEndpoint ?? ''}
        onChange={(event) => setSettings({ ...settings, sarashinaEndpoint: event.currentTarget.value })} />
    </Field>
    <Field label="Model">
      <Input id="model" aria-label="Model" width={60} value={settings.model ?? ''}
        onChange={(event) => setSettings({ ...settings, model: event.currentTarget.value })} />
    </Field>
    <Field label="Sarashina API key">
      <SecretInput id="backend-secret" aria-label="Sarashina API key" width={60} value={secret}
        isConfigured={configured} placeholder={configured ? 'configured' : undefined}
        onReset={() => { setConfigured(false); setSecret(''); setResetRequested(true); }}
        onChange={(event) => setSecret(event.currentTarget.value)} />
    </Field>
    <Button type="submit">Save settings</Button>
  </form>;
}

export default AppConfig;

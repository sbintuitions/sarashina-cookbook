import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppConfig } from './AppConfig';
import { getBackendSrv, locationService } from '@grafana/runtime';

jest.mock('@grafana/ui', () => ({
  Button: ({ children, ...props }: { children: React.ReactNode }) => <button {...props}>{children}</button>,
  Field: ({ label, children }: { label: string; children: React.ReactNode }) => <label>{label}{children}</label>,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  SecretInput: ({ isConfigured, onReset, value, ...props }: { isConfigured: boolean; onReset: () => void; value: string }) => isConfigured
    ? <><input {...props} type="password" value="configured" readOnly /><button type="button" onClick={onReset}>Reset</button></>
    : <input {...props} type="password" value={value} readOnly={false} />,
}));
jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(),
  locationService: { reload: jest.fn() },
}));

const post = jest.fn().mockResolvedValue({});

describe('AppConfig', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getBackendSrv as jest.Mock).mockReturnValue({ post });
  });

  it('saves Prometheus/model/endpoint and only sends a newly entered secret', async () => {
    const meta = { id: 'sbintuitions-monitor-app', enabled: true, jsonData: {}, secureJsonFields: {} };
    render(<AppConfig plugin={{ meta } as never} query={{}} />);
    fireEvent.change(screen.getByLabelText('Prometheus URL'), { target: { value: 'http://prometheus:9090' } });
    fireEvent.change(screen.getByLabelText('Sarashina endpoint'), { target: { value: 'https://api.example.test/v1' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'model-x' } });
    fireEvent.change(screen.getByLabelText('Prometheus datasource UID'), { target: { value: 'prometheus-main' } });
    fireEvent.change(screen.getByLabelText('Sarashina API key'), { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/plugins/sbintuitions-monitor-app/settings', expect.objectContaining({
      jsonData: { prometheusUrl: 'http://prometheus:9090', sarashinaEndpoint: 'https://api.example.test/v1', model: 'model-x', prometheusDatasourceUid: 'prometheus-main' },
      secureJsonData: { sarashinaApiKey: 'new-secret' },
    })));
    expect(locationService.reload).toHaveBeenCalled();
  });

  it('preserves an empty datasource UID and the existing pinned state', async () => {
    const meta = {
      id: 'sbintuitions-monitor-app', enabled: true, pinned: false,
      jsonData: { prometheusDatasourceUid: 'prometheus' }, secureJsonFields: {},
    };
    render(<AppConfig plugin={{ meta } as never} query={{}} />);
    expect(screen.getByLabelText('Prometheus datasource UID')).toHaveValue('prometheus');
    fireEvent.change(screen.getByLabelText('Prometheus datasource UID'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/plugins/sbintuitions-monitor-app/settings', expect.objectContaining({
      pinned: false,
      jsonData: { prometheusDatasourceUid: '' },
      secureJsonData: {},
    })));
  });

  it('deletes a configured secret after reset when no new value is entered', async () => {
    const meta = { id: 'sbintuitions-monitor-app', enabled: true, jsonData: {}, secureJsonFields: { sarashinaApiKey: true } };
    render(<AppConfig plugin={{ meta } as never} query={{}} />);
    const input = screen.getByDisplayValue('configured');
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByLabelText('Sarashina API key')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/plugins/sbintuitions-monitor-app/settings', expect.objectContaining({
      secureJsonData: { sarashinaApiKey: '' },
    })));
  });

  it('overwrites a configured secret with a new value entered after reset', async () => {
    const meta = { id: 'sbintuitions-monitor-app', enabled: true, jsonData: {}, secureJsonFields: { sarashinaApiKey: true } };
    render(<AppConfig plugin={{ meta } as never} query={{}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.change(screen.getByLabelText('Sarashina API key'), { target: { value: 'replacement-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/plugins/sbintuitions-monitor-app/settings', expect.objectContaining({
      secureJsonData: { sarashinaApiKey: 'replacement-secret' },
    })));
  });

  it('preserves a configured secret that was not reset or edited', async () => {
    const meta = { id: 'sbintuitions-monitor-app', enabled: true, jsonData: {}, secureJsonFields: { sarashinaApiKey: true } };
    render(<AppConfig plugin={{ meta } as never} query={{}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/plugins/sbintuitions-monitor-app/settings', expect.objectContaining({
      secureJsonData: {},
    })));
  });
});

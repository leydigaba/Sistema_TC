import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { useAuth } from '../../auth';
import { post, patch } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import {
  Alert, Badge, Button, Card, Check, Field, Input, Modal, PageHeader, Spinner, Table, useToast,
} from '../../components/ui';

function CatalogCard({ kind, title }) {
  const { can } = useAuth();
  const { data, loading, reload } = useApi(`/inventory/${kind}?all=1`);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { name: editing.name, description: editing.description || null, active: editing.active };
      if (editing.id) await patch(`/inventory/${kind}/${editing.id}`, body);
      else await post(`/inventory/${kind}`, body);
      toast('Guardado.');
      setEditing(null);
      reload();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Card title={title} flush actions={can('inventory.manage') && <Button size="sm" icon={Plus} onClick={() => { setError(null); setEditing({ name: '', description: '', active: true }); }}>Agregar</Button>}>
      {loading && !data ? <Spinner /> : (
        <Table
          rows={data || []}
          columns={[
            { key: 'name', label: 'Nombre', render: (r) => <span className="strong">{r.name}</span> },
            { key: 'count', label: 'Productos', num: true, render: (r) => r.product_count },
            { key: 'active', label: 'Estado', render: (r) => (r.active ? <Badge tone="accent">Activo</Badge> : <Badge>Inactivo</Badge>) },
            ...(can('inventory.manage') ? [{ key: 'edit', label: '', render: (r) => <Button size="sm" variant="ghost" icon={Pencil} aria-label="Editar" onClick={() => { setError(null); setEditing(r); }} /> }] : []),
          ]}
        />
      )}
      <Modal
        open={Boolean(editing)}
        title={editing?.id ? `Editar ${editing?.name}` : `Nueva ${kind === 'categories' ? 'categoría' : 'marca'}`}
        onClose={() => setEditing(null)}
        footer={<><Button onClick={() => setEditing(null)}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!editing?.name?.trim()} onClick={save}>Guardar</Button></>}
      >
        {editing && (
          <div className="stack">
            <Field label="Nombre" required><Input value={editing.name} maxLength={80} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            {kind === 'categories' && <Field label="Descripción"><Input value={editing.description || ''} maxLength={300} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></Field>}
            <Check label="Activo" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} />
            {error && <Alert tone="error">{error}</Alert>}
          </div>
        )}
      </Modal>
    </Card>
  );
}

export default function Catalogs() {
  return (
    <>
      <PageHeader crumbs={[{ label: 'Inventario', to: '/inventario' }, { label: 'Catálogos' }]} title="Categorías y marcas" />
      <div className="grid cols-2">
        <CatalogCard kind="categories" title="Categorías" />
        <CatalogCard kind="brands" title="Marcas" />
      </div>
    </>
  );
}

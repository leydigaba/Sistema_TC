export const REPAIR_STATUS = {
  received: 'Recibida',
  pending_diagnosis: 'Pendiente de diagnóstico',
  diagnosing: 'En diagnóstico',
  awaiting_approval: 'Esperando autorización',
  repairing: 'En reparación',
  awaiting_parts: 'Esperando refacciones',
  finished: 'Terminada',
  ready: 'Lista para entregar',
  delivered: 'Entregada',
  cancelled: 'Cancelada',
};
export const REPAIR_FLOW = ['received', 'pending_diagnosis', 'diagnosing', 'awaiting_approval', 'repairing', 'awaiting_parts', 'finished', 'ready', 'delivered'];
export const REPAIR_TONE = {
  received: 'outline', pending_diagnosis: 'outline', diagnosing: 'accent', awaiting_approval: 'warn',
  repairing: 'accent', awaiting_parts: 'warn', finished: 'accent', ready: 'accent', delivered: '', cancelled: 'danger',
};

export const PRODUCT_TYPE = {
  computer: 'Computadora', laptop: 'Laptop', component: 'Componente', accessory: 'Accesorio', spare_part: 'Refacción', other: 'Otro',
};
export const EQUIPMENT_TYPE = {
  laptop: 'Laptop', desktop: 'Escritorio', all_in_one: 'Todo en uno', tablet: 'Tablet', printer: 'Impresora', monitor: 'Monitor', other: 'Otro',
};
export const PAYMENT_METHOD = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia' };
export const MOVEMENT_TYPE = {
  initial: 'Existencia inicial', purchase: 'Compra', sale: 'Venta', sale_cancel: 'Cancelación de venta',
  repair_part: 'Refacción usada', repair_part_return: 'Refacción devuelta', manual_in: 'Entrada manual',
  manual_out: 'Salida manual', adjustment: 'Ajuste',
};
export const PURCHASE_STATUS = { pending: 'Pendiente', received: 'Recibida', cancelled: 'Cancelada' };
export const PERMISSION_MODULE = {
  dashboard: 'Panel', inventory: 'Inventario', sales: 'Ventas', repairs: 'Reparaciones', customers: 'Clientes',
  suppliers: 'Proveedores y compras', reports: 'Reportes', admin: 'Administración',
};

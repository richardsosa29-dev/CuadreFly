/**
 * Qué ve y qué hace cada puesto en el panel. La API aplica las mismas reglas (api/app/tenancy.py);
 * aquí solo se esconden los botones y pestañas que no le sirven a cada uno.
 *   owner / manager / superadmin: todo
 *   cashier: pedidos (incluido cancelar), pagos, cuadre de motorizados y marcar agotados
 *   kitchen: preparar pedidos y marcar agotados
 *   rider: no entra al panel; ve sus entregas en /moto (web/src/rider)
 */
export type Role = 'owner' | 'manager' | 'cashier' | 'kitchen' | 'rider' | 'superadmin'

export const isManager = (role: Role) => role === 'owner' || role === 'manager' || role === 'superadmin'
export const canSeePayments = (role: Role) => isManager(role) || role === 'cashier'
export const canCancelOrders = canSeePayments
export const isKitchen = (role: Role) => role === 'kitchen'

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Dueño',
  manager: 'Gerente',
  cashier: 'Caja',
  kitchen: 'Cocina',
  rider: 'Motorizado',
  superadmin: 'Soporte CuadreFly',
}

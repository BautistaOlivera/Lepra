import { lazy, Suspense, type ReactNode } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { CatalogLayout } from '@/layouts/CatalogLayout'
import { AdminLayout } from '@/layouts/AdminLayout'
import { AuthGuard } from '@/components/AuthGuard'
import { AdminGuard } from '@/components/AdminGuard'
import { Login } from '@/views/Login'
import { LoadingCenter } from '@/components/LoadingOverlay'
import { isAdminUser } from '@/offline/admin'

const Catalogo = lazy(() => import('@/views/Catalogo').then((m) => ({ default: m.Catalogo })))
const Carrito = lazy(() => import('@/views/Carrito').then((m) => ({ default: m.Carrito })))
const ProductoDetalle = lazy(() =>
  import('@/views/ProductoDetalle').then((m) => ({ default: m.ProductoDetalle })),
)
const Admin = lazy(() => import('@/views/Admin').then((m) => ({ default: m.Admin })))
const Clientes = lazy(() => import('@/views/Clientes').then((m) => ({ default: m.Clientes })))
const Productos = lazy(() => import('@/views/Productos').then((m) => ({ default: m.Productos })))
const Pedidos = lazy(() => import('@/views/Pedidos').then((m) => ({ default: m.Pedidos })))
const Estadisticas = lazy(() =>
  import('@/views/Estadisticas').then((m) => ({ default: m.Estadisticas })),
)
const Proveedores = lazy(() => import('@/views/Proveedores').then((m) => ({ default: m.Proveedores })))
const Empleados = lazy(() => import('@/views/Empleados').then((m) => ({ default: m.Empleados })))

function AdminOnly({ children }: { children: ReactNode }) {
  if (!isAdminUser()) return <Navigate to="/admin/pedidos" replace />
  return <>{children}</>
}

function LazyPage({ children }: { children: ReactNode }) {
  return <Suspense fallback={<LoadingCenter message="Cargando..." />}>{children}</Suspense>
}

export function AppRoutes() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<CatalogLayout />}>
          <Route
            index
            element={
              <LazyPage>
                <Catalogo />
              </LazyPage>
            }
          />
          <Route
            path="producto/:id"
            element={
              <LazyPage>
                <ProductoDetalle />
              </LazyPage>
            }
          />
          <Route
            path="carrito"
            element={
              <LazyPage>
                <Carrito />
              </LazyPage>
            }
          />
          <Route path="login" element={<Login />} />
        </Route>

        <Route
          path="/admin"
          element={
            <AuthGuard>
              <AdminGuard>
                <AdminLayout />
              </AdminGuard>
            </AuthGuard>
          }
        >
          <Route
            index
            element={
              <AdminOnly>
                <LazyPage>
                  <Admin />
                </LazyPage>
              </AdminOnly>
            }
          />
          <Route
            path="clientes"
            element={
              <LazyPage>
                <Clientes />
              </LazyPage>
            }
          />
          <Route
            path="productos"
            element={
              <LazyPage>
                <Productos />
              </LazyPage>
            }
          />
          <Route
            path="pedidos"
            element={
              <LazyPage>
                <Pedidos />
              </LazyPage>
            }
          />
          <Route
            path="proveedores"
            element={
              <AdminOnly>
                <LazyPage>
                  <Proveedores />
                </LazyPage>
              </AdminOnly>
            }
          />
          <Route
            path="estadisticas"
            element={
              <AdminOnly>
                <LazyPage>
                  <Estadisticas />
                </LazyPage>
              </AdminOnly>
            }
          />
          <Route
            path="empleados"
            element={
              <AdminOnly>
                <LazyPage>
                  <Empleados />
                </LazyPage>
              </AdminOnly>
            }
          />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

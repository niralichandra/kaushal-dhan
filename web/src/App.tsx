import { Link, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import { AnonymousOnly, RequireAdmin, RequireAuth, RequireVerified } from "./components/guards";
import { Layout } from "./components/Layout";
import { ToastProvider } from "./components/toast";
import { Empty } from "./components/ui";
import { CreditsPage, NotificationsPage, ProfilePage, SettingsPage } from "./pages/AccountPages";
import { AdminPage } from "./pages/admin/AdminPage";
import { ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage, VerifyEmailPage } from "./pages/AuthPages";
import { BrowsePage } from "./pages/BrowsePage";
import { HomePage } from "./pages/HomePage";
import { ListingDetailPage, ListingFormPage, MyListingsPage } from "./pages/ListingPages";
import { TaskDetailPage, TasksPage } from "./pages/TaskPages";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="listings" element={<BrowsePage />} />
        <Route path="listings/new" element={<RequireVerified><ListingFormPage /></RequireVerified>} />
        <Route path="listings/:id" element={<ListingDetailPage />} />
        <Route path="listings/:id/edit" element={<RequireVerified><ListingFormPage /></RequireVerified>} />
        <Route path="users/:id" element={<ProfilePage />} />

        <Route path="login" element={<AnonymousOnly><LoginPage /></AnonymousOnly>} />
        <Route path="register" element={<AnonymousOnly><RegisterPage /></AnonymousOnly>} />
        <Route path="forgot-password" element={<ForgotPasswordPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route path="verify-email" element={<VerifyEmailPage />} />

        <Route path="tasks" element={<RequireAuth><TasksPage /></RequireAuth>} />
        <Route path="tasks/:id" element={<RequireAuth><TaskDetailPage /></RequireAuth>} />
        <Route path="me/listings" element={<RequireAuth><MyListingsPage /></RequireAuth>} />
        <Route path="credits" element={<RequireAuth><CreditsPage /></RequireAuth>} />
        <Route path="notifications" element={<RequireAuth><NotificationsPage /></RequireAuth>} />
        <Route path="settings" element={<RequireAuth><SettingsPage /></RequireAuth>} />
        <Route path="admin/*" element={<RequireAdmin><AdminPage /></RequireAdmin>} />

        <Route path="*" element={<Empty page title="Page not found" action={<Link to="/" className="btn btn-secondary">Go home</Link>}>That link doesn't lead anywhere.</Empty>} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </ToastProvider>
  );
}

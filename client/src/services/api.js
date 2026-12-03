import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || '/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 10000,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

let refreshPromise = null;

const buildCustomError = (error) => {
  const isNetworkError = !error?.response && Boolean(error?.message);
  const status = error?.response?.status;
  let message = error?.response?.data?.message || error?.message || 'An unexpected error occurred';

  if (status === 429) {
    message = "You're making requests a little too quickly. Please wait a moment and try again.";
  }

  return {
    message,
    statusCode: status || (isNetworkError ? 0 : 500),
    errorCode:
      error?.response?.data?.errorCode ||
      (isNetworkError ? 'NETWORK_ERROR' : status === 429 ? 'RATE_LIMITED' : null),
    isNetworkError,
    errors: error?.response?.data?.errors || null,
    raw: error
  };
};

const clearAuthAndRedirect = () => {
  const priorRole = (localStorage.getItem('appointease_role') || '').toUpperCase();
  localStorage.removeItem('appointease_token');
  localStorage.removeItem('appointease_role');
  localStorage.removeItem('appointease_user');

  if (typeof window !== 'undefined') {
    const path = window.location.pathname;
    const authRoutes = [
      '/login',
      '/provider/login',
      '/admin/login',
      '/register',
      '/forgot-password',
      '/reset-password',
      '/verify-email'
    ];
    const isAuthRoute = authRoutes.some((p) => path === p || path.startsWith(p + '/'));

    if (!isAuthRoute) {
      const redirectQuery = encodeURIComponent(path + window.location.search);
      if (path.startsWith('/admin') || priorRole === 'ADMIN') {
        window.location.href = `/admin/login?redirect=${redirectQuery}`;
      } else if (path.startsWith('/provider') || priorRole === 'PROVIDER') {
        window.location.href = `/provider/login?redirect=${redirectQuery}`;
      } else {
        const publicRoutes = ['/', '/services', '/providers'];
        const isPublicCatalog = publicRoutes.some((p) => (p === '/' ? path === '/' : path.startsWith(p)));
        if (!isPublicCatalog) {
          window.location.href = `/login?redirect=${redirectQuery}`;
        }
      }
    }
  }
};

const requestAccessTokenRefresh = async () => {
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${API_BASE_URL}/auth/refresh`, {}, { withCredentials: true, timeout: 10000 })
      .then((res) => {
        const payload = res.data?.data || res.data;
        const newToken = payload?.token;
        if (!newToken) {
          throw new Error('Refresh endpoint did not return an access token');
        }
        localStorage.setItem('appointease_token', newToken);
        if (payload?.user) {
          localStorage.setItem('appointease_role', payload.user.role);
          localStorage.setItem('appointease_user', JSON.stringify(payload.user));
        }
        return newToken;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
};

// Request interceptor to attach JWT token if present in localStorage
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('appointease_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor for centralized error extraction, token refresh & session management
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error?.config;
    const status = error?.response?.status;
    const requestUrl = originalRequest?.url || '';
    const isAuthEndpoint = [
      '/auth/login',
      '/auth/register',
      '/auth/refresh',
      '/auth/logout',
      '/auth/forgot-password',
      '/auth/reset-password'
    ].some((ep) => requestUrl.includes(ep));

    // Only attempt silent refresh on 401 for non-auth endpoints that haven't already retried
    if (status === 401 && originalRequest && !originalRequest._retry && !isAuthEndpoint) {
      originalRequest._retry = true;
      try {
        const newToken = await requestAccessTokenRefresh();
        originalRequest.headers = originalRequest.headers || {};
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        clearAuthAndRedirect();
        return Promise.reject(buildCustomError(refreshError));
      }
    }

    // If a retried request still returns 401, clear auth and redirect
    if (status === 401 && originalRequest?._retry) {
      clearAuthAndRedirect();
    }

    return Promise.reject(buildCustomError(error));
  }
);

// Authentication Services
export const login = async (credentials) => {
  const response = await api.post('/auth/login', credentials);
  return response.data;
};

export const register = async (userData) => {
  const response = await api.post('/auth/register', userData);
  return response.data;
};

export const refreshSession = () => requestAccessTokenRefresh();

export const getMe = async () => {
  const response = await api.get('/auth/me');
  return response.data;
};

export const getProfile = async () => {
  const response = await api.get('/auth/profile');
  return response.data;
};

export const logout = async () => {
  const role = (localStorage.getItem('appointease_role') || '').toUpperCase();
  try {
    await api.post('/auth/logout');
  } catch {
    // Proceed with local cleanup even if backend is unreachable
  }
  localStorage.removeItem('appointease_token');
  localStorage.removeItem('appointease_role');
  localStorage.removeItem('appointease_user');

  if (typeof window !== 'undefined') {
    const path = window.location.pathname;
    if (path.startsWith('/admin') || role === 'ADMIN') {
      window.location.href = '/admin/login';
    } else if (path.startsWith('/provider') || role === 'PROVIDER') {
      window.location.href = '/provider/login';
    } else {
      window.location.href = '/login';
    }
  }
};

export const logoutAll = async () => {
  const role = (localStorage.getItem('appointease_role') || '').toUpperCase();
  try {
    await api.post('/auth/logout-all');
  } catch {
    // Proceed with local cleanup
  }
  localStorage.removeItem('appointease_token');
  localStorage.removeItem('appointease_role');
  localStorage.removeItem('appointease_user');

  if (typeof window !== 'undefined') {
    const path = window.location.pathname;
    if (path.startsWith('/admin') || role === 'ADMIN') {
      window.location.href = '/admin/login';
    } else if (path.startsWith('/provider') || role === 'PROVIDER') {
      window.location.href = '/provider/login';
    } else {
      window.location.href = '/login';
    }
  }
};

// API Service functions
export const checkHealth = async () => {
  const response = await api.get('/health');
  return response.data;
};

export const getServices = async (params = {}) => {
  const response = await api.get('/services', { params });
  return response.data;
};

export const getServiceById = async (id) => {
  const response = await api.get(`/services/${id}`);
  return response.data;
};

export const getProviders = async (params = {}) => {
  const response = await api.get('/providers', { params });
  return response.data;
};

export const getProviderById = async (id) => {
  const response = await api.get(`/providers/${id}`);
  return response.data;
};

export const getProviderAvailability = async (id) => {
  const response = await api.get(`/providers/${id}/availability`);
  return response.data;
};

export const getAvailableSlots = async (params = {}) => {
  const response = await api.get('/availability/slots', { params });
  return response.data;
};

export const getAdminOverview = async () => {
  const response = await api.get('/admin/overview');
  return response.data;
};

export const getAdminAppointments = async (params = {}) => {
  const response = await api.get('/admin/appointments', { params });
  return response.data;
};

export const updateAdminAppointmentStatus = async (id, data = {}) => {
  const response = await api.patch(`/admin/appointments/${id}/status`, data);
  return response.data;
};

export const getAdminProviders = async (params = {}) => {
  const response = await api.get('/admin/providers', { params });
  return response.data;
};

export const createAdminProvider = async (providerData) => {
  const response = await api.post('/admin/providers', providerData);
  return response.data;
};

export const updateAdminProvider = async (id, providerData) => {
  const response = await api.patch(`/admin/providers/${id}`, providerData);
  return response.data;
};

export const getAdminServices = async (params = {}) => {
  const response = await api.get('/admin/services', { params });
  return response.data;
};

export const createAdminService = async (serviceData) => {
  const response = await api.post('/admin/services', serviceData);
  return response.data;
};

export const updateAdminService = async (id, serviceData) => {
  const response = await api.patch(`/admin/services/${id}`, serviceData);
  return response.data;
};

export const getAdminAvailabilities = async (params = {}) => {
  const response = await api.get('/admin/availabilities', { params });
  return response.data;
};

export const createAdminAvailability = async (availabilityData) => {
  const response = await api.post('/admin/availabilities', availabilityData);
  return response.data;
};

export const updateAdminAvailability = async (id, availabilityData) => {
  const response = await api.patch(`/admin/availabilities/${id}`, availabilityData);
  return response.data;
};

export const deleteAdminAvailability = async (id) => {
  const response = await api.delete(`/admin/availabilities/${id}`);
  return response.data;
};

export const getAdminUsers = async (params = {}) => {
  const response = await api.get('/admin/users', { params });
  return response.data;
};

export const updateAdminUser = async (id, userData) => {
  const response = await api.patch(`/admin/users/${id}`, userData);
  return response.data;
};

// Provider Console API Functions
export const getProviderDashboard = async () => {
  const response = await api.get('/provider/console/dashboard');
  return response.data;
};

export const getProviderConsoleAppointments = async (params = {}) => {
  const response = await api.get('/provider/console/appointments', { params });
  return response.data;
};

export const updateProviderConsoleAppointmentStatus = async (id, data = {}) => {
  const response = await api.patch(`/provider/console/appointments/${id}/status`, data);
  return response.data;
};

export const getProviderConsoleAvailability = async () => {
  const response = await api.get('/provider/console/availability');
  return response.data;
};

export const createProviderConsoleAvailability = async (availabilityData) => {
  const response = await api.post('/provider/console/availability', availabilityData);
  return response.data;
};

export const deleteProviderConsoleAvailability = async (id) => {
  const response = await api.delete(`/provider/console/availability/${id}`);
  return response.data;
};

export const getProviderConsoleServices = async () => {
  const response = await api.get('/provider/console/services');
  return response.data;
};

export const getProviderConsoleProfile = async () => {
  const response = await api.get('/provider/console/profile');
  return response.data;
};

export const updateProviderConsoleProfile = async (profileData) => {
  const response = await api.patch('/provider/console/profile', profileData);
  return response.data;
};

export const updateProviderConsoleAvailability = async (id, data) => {
  const response = await api.patch(`/provider/console/availability/${id}`, data);
  return response.data;
};

export const createAppointment = async (bookingData, idempotencyKey = null) => {
  const headers = {};
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  const response = await api.post('/appointments', bookingData, { headers });
  return response.data;
};

export const getMyAppointments = async (params = {}) => {
  const response = await api.get('/appointments', { params });
  return response.data;
};

export const getAppointmentById = async (id) => {
  const response = await api.get(`/appointments/${id}`);
  return response.data;
};

export const cancelAppointment = async (id, data = {}) => {
  const response = await api.patch(`/appointments/${id}/cancel`, data);
  return response.data;
};

export const rescheduleAppointment = async (id, data = {}) => {
  const response = await api.patch(`/appointments/${id}/reschedule`, data);
  return response.data;
};

export const getSmartRecommendations = async ({ query }) => {
  const response = await api.post('/ai/time-recommendations', { query });
  return response.data;
};

// Notifications API (Milestone 8)
export const getNotifications = async (params = {}) => {
  const response = await api.get('/notifications', { params });
  return response.data;
};

export const markNotificationAsRead = async (id) => {
  const response = await api.patch(`/notifications/${id}/read`);
  return response.data;
};

export const markAllNotificationsAsRead = async () => {
  const response = await api.patch('/notifications/read-all');
  return response.data;
};

// Doctor Registration & Approval APIs
export const registerDoctor = async (doctorData) => {
  const response = await api.post('/auth/doctor/register', doctorData);
  return response.data;
};

export const resubmitDoctorApplication = async (doctorData) => {
  const response = await api.post('/auth/doctor/resubmit', doctorData);
  return response.data;
};

export const getAdminDoctorRequests = async (params = {}) => {
  const response = await api.get('/admin/doctor-requests', { params });
  return response.data;
};

export const approveDoctorRequest = async (id) => {
  const response = await api.patch(`/admin/doctor-requests/${id}/approve`);
  return response.data;
};

export const rejectDoctorRequest = async (id, reason = '') => {
  const response = await api.patch(`/admin/doctor-requests/${id}/reject`, { reason });
  return response.data;
};

export const suspendDoctorAccount = async (id, reason = '') => {
  const response = await api.patch(`/admin/doctor-requests/${id}/suspend`, { reason });
  return response.data;
};

export const reactivateDoctorAccount = async (id) => {
  const response = await api.patch(`/admin/doctor-requests/${id}/reactivate`);
  return response.data;
};

export default api;

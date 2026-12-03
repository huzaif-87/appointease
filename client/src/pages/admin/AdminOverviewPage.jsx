import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  Clock,
  UserCheck,
  Users,
  Briefcase,
  RefreshCw,
  TrendingUp,
  CheckCircle2,
  Plus,
  ArrowRight,
  ShieldCheck
} from 'lucide-react';
import Card, { CardHeader } from '../../components/common/Card';
import Button from '../../components/common/Button';
import LoadingState from '../../components/common/LoadingState';
import ErrorState from '../../components/common/ErrorState';
import { getAdminOverview, getAdminDoctorRequests } from '../../services/api';

export const AdminOverviewPage = () => {
  const [data, setData] = useState(null);
  const [pendingDoctors, setPendingDoctors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchOverview = async () => {
    setLoading(true);
    setError(null);
    try {
      const [response, requestsRes] = await Promise.all([
        getAdminOverview(),
        getAdminDoctorRequests({ status: 'PENDING' }).catch(() => null)
      ]);
      setData(response?.data || response);
      setPendingDoctors(requestsRes?.data?.requests || []);
    } catch (err) {
      setError(err.message || 'Failed to retrieve admin overview metrics');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOverview();
  }, []);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">Executive Dashboard</h1>
          <p className="text-xs text-slate-500 mt-1">
            Aggregated clinical metrics and live operational indicators queried from MongoDB
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={fetchOverview}
          isLoading={loading}
          icon={RefreshCw}
          className="self-start sm:self-auto"
        >
          Refresh Metrics
        </Button>
      </div>

      {/* Quick Action Navigation Buttons (Part 4 requirement) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Link to="/admin/providers?action=add">
          <Button variant="primary" size="sm" icon={Plus} className="w-full justify-center bg-teal-600 hover:bg-teal-700">
            Add Provider
          </Button>
        </Link>
        <Link to="/admin/services?action=add">
          <Button variant="primary" size="sm" icon={Plus} className="w-full justify-center bg-sky-600 hover:bg-sky-700">
            Add Service
          </Button>
        </Link>
        <Link to="/admin/availability">
          <Button variant="secondary" size="sm" icon={Clock} className="w-full justify-center">
            Manage Availability
          </Button>
        </Link>
        <Link to="/admin/appointments">
          <Button variant="secondary" size="sm" icon={Calendar} className="w-full justify-center">
            View Appointments
          </Button>
        </Link>
      </div>

      {loading ? (
        <Card className="py-16">
          <LoadingState message="Loading aggregated database metrics..." />
        </Card>
      ) : error ? (
        <ErrorState
          title="Overview Retrieval Notice"
          message={error}
          onRetry={fetchOverview}
        />
      ) : data ? (
        <div className="space-y-6">
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Link to="/admin/appointments">
              <Card className="bg-white hover:border-teal-400 transition-all cursor-pointer shadow-2xs hover:shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Appointments</p>
                    <p className="text-2xl font-extrabold text-slate-900 mt-1">
                      {data.kpis?.totalAppointments ?? 0}
                    </p>
                    <p className="text-[11px] text-teal-600 mt-1 font-semibold flex items-center">
                      <TrendingUp className="w-3 h-3 mr-1" />
                      Historical & Upcoming
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center font-bold">
                    <Calendar className="w-5 h-5" />
                  </div>
                </div>
              </Card>
            </Link>

            <Link to="/admin/appointments?date=today">
              <Card className="bg-white hover:border-sky-400 transition-all cursor-pointer shadow-2xs hover:shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Today's Appointments</p>
                    <p className="text-2xl font-extrabold text-slate-900 mt-1">
                      {data.kpis?.todayAppointments ?? 0}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1 font-medium flex items-center">
                      <Clock className="w-3 h-3 mr-1" />
                      Scheduled for today
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center font-bold">
                    <Clock className="w-5 h-5" />
                  </div>
                </div>
              </Card>
            </Link>

            <Link to="/admin/providers">
              <Card className="bg-white hover:border-emerald-400 transition-all cursor-pointer shadow-2xs hover:shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active Providers</p>
                    <p className="text-2xl font-extrabold text-slate-900 mt-1">
                      {data.kpis?.activeProviders ?? 0}
                    </p>
                    <p className="text-[11px] text-emerald-600 mt-1 font-semibold flex items-center">
                      <CheckCircle2 className="w-3 h-3 mr-1" />
                      {data.kpis?.totalProviders ?? 0} Total Doctors
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold">
                    <UserCheck className="w-5 h-5" />
                  </div>
                </div>
              </Card>
            </Link>

            <Link to="/admin/users?role=PATIENT">
              <Card className="bg-white hover:border-indigo-400 transition-all cursor-pointer shadow-2xs hover:shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Registered Patients</p>
                    <p className="text-2xl font-extrabold text-slate-900 mt-1">
                      {data.kpis?.registeredPatients ?? 0}
                    </p>
                    <p className="text-[11px] text-indigo-600 mt-1 font-semibold flex items-center">
                      <Users className="w-3 h-3 mr-1" />
                      PATIENT Role Accounts
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                    <Users className="w-5 h-5" />
                  </div>
                </div>
              </Card>
            </Link>
          </div>

          {/* Pending Doctor Approval Requests Alert & Preview */}
          <Card className="border-amber-200 bg-amber-50/50">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-amber-200/70">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Pending Doctor Approval Requests ({data.kpis?.pendingDoctorRequests ?? pendingDoctors.length})
                  </h3>
                  <p className="text-xs text-slate-600">
                    Doctors awaiting administrator verification before accessing the Doctor Portal
                  </p>
                </div>
              </div>
              <Link
                to="/admin/doctor-requests"
                className="text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 px-3 py-1.5 rounded-lg inline-flex items-center self-start sm:self-auto transition-colors"
              >
                <span>Review Requests</span>
                <ArrowRight className="w-3.5 h-3.5 ml-1" />
              </Link>
            </div>

            {pendingDoctors.length === 0 ? (
              <p className="text-xs text-slate-500 pt-3">No pending doctor registration requests right now.</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3">
                {pendingDoctors.slice(0, 4).map((doc) => (
                  <div
                    key={doc._id}
                    className="p-3 rounded-xl bg-white border border-amber-200/80 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-slate-900 truncate">{doc.name}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {doc.specialty} • {doc.qualification}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">{doc.email}</p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 flex-shrink-0">
                      PENDING
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Appointments Status & Service Catalog */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Card className="lg:col-span-2">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Appointment Status Distribution</h3>
                  <p className="text-xs text-slate-500">Live counts calculated from active appointment documents</p>
                </div>
                <Link to="/admin/appointments" className="text-xs font-semibold text-teal-600 hover:text-teal-700 flex items-center">
                  <span>Manage All</span>
                  <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Link to="/admin/appointments?status=CONFIRMED" className="p-4 rounded-xl bg-teal-50/70 border border-teal-200/80 hover:bg-teal-100/60 transition-colors">
                  <span className="text-xs text-teal-900 font-extrabold block">CONFIRMED</span>
                  <div className="text-2xl font-black text-teal-950 mt-1">
                    {data.appointmentsByStatus?.CONFIRMED ?? 0}
                  </div>
                  <span className="text-[10px] text-teal-700 font-medium">Upcoming visits</span>
                </Link>

                <Link to="/admin/appointments?status=COMPLETED" className="p-4 rounded-xl bg-blue-50/70 border border-blue-200/80 hover:bg-blue-100/60 transition-colors">
                  <span className="text-xs text-blue-900 font-extrabold block">COMPLETED</span>
                  <div className="text-2xl font-black text-blue-950 mt-1">
                    {data.appointmentsByStatus?.COMPLETED ?? 0}
                  </div>
                  <span className="text-[10px] text-blue-700 font-medium">Past consultations</span>
                </Link>

                <Link to="/admin/appointments?status=CANCELLED" className="p-4 rounded-xl bg-rose-50/70 border border-rose-200/80 hover:bg-rose-100/60 transition-colors">
                  <span className="text-xs text-rose-900 font-extrabold block">CANCELLED</span>
                  <div className="text-2xl font-black text-rose-950 mt-1">
                    {data.appointmentsByStatus?.CANCELLED ?? 0}
                  </div>
                  <span className="text-[10px] text-rose-700 font-medium">With audit reasons</span>
                </Link>

                <Link to="/admin/appointments?status=NO_SHOW" className="p-4 rounded-xl bg-amber-50/70 border border-amber-200/80 hover:bg-amber-100/60 transition-colors">
                  <span className="text-xs text-amber-900 font-extrabold block">NO_SHOW</span>
                  <div className="text-2xl font-black text-amber-950 mt-1">
                    {data.appointmentsByStatus?.NO_SHOW ?? 0}
                  </div>
                  <span className="text-[10px] text-amber-700 font-medium">Missed appointments</span>
                </Link>
              </div>
            </Card>

            <Card>
              <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Clinical Service Catalog</h3>
                  <p className="text-xs text-slate-500">Configured medical services</p>
                </div>
                <Link to="/admin/services" className="text-xs font-semibold text-teal-600 hover:text-teal-700 flex items-center">
                  <span>Catalog</span>
                  <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="flex items-center space-x-2.5">
                    <Briefcase className="w-4 h-4 text-teal-600" />
                    <span className="text-xs font-bold text-slate-800">Total Services</span>
                  </div>
                  <span className="text-xl font-extrabold text-slate-900">
                    {data.kpis?.totalServices ?? 0}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-teal-50/60 border border-teal-200/70 text-xs text-slate-600 space-y-1">
                  <div className="font-bold text-teal-950 flex items-center">
                    <ShieldCheck className="w-3.5 h-3.5 mr-1 text-teal-600" />
                    Authoritative Backend RBAC
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-600">
                    All administrative operations enforce strict JWT verification (`protect` + `requireRole('ADMIN')`) at database layer.
                  </p>
                </div>
              </div>
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default AdminOverviewPage;

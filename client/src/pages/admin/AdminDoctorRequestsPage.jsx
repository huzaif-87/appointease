import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  XCircle,
  PauseCircle,
  PlayCircle,
  Search,
  RefreshCw,
  Clock,
  Award,
  IndianRupee,
  Stethoscope
} from 'lucide-react';
import Card from '../../components/common/Card';
import Button from '../../components/common/Button';
import LoadingState from '../../components/common/LoadingState';
import ErrorState from '../../components/common/ErrorState';
import {
  getAdminDoctorRequests,
  approveDoctorRequest,
  rejectDoctorRequest,
  suspendDoctorAccount,
  reactivateDoctorAccount
} from '../../services/api';

const STATUS_TABS = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'ALL'];

const STATUS_BADGE = {
  PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
  APPROVED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  REJECTED: 'bg-rose-100 text-rose-800 border-rose-200',
  SUSPENDED: 'bg-slate-200 text-slate-800 border-slate-300'
};

export const AdminDoctorRequestsPage = () => {
  const [requests, setRequests] = useState([]);
  const [counts, setCounts] = useState({ PENDING: 0, APPROVED: 0, REJECTED: 0, SUSPENDED: 0 });
  const [selectedStatus, setSelectedStatus] = useState('PENDING');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [banner, setBanner] = useState(null);

  const fetchRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getAdminDoctorRequests({
        status: selectedStatus,
        search: search.trim() || undefined
      });
      setRequests(res?.data?.requests || []);
      if (res?.data?.counts) {
        setCounts(res.data.counts);
      }
    } catch (err) {
      setError(err?.message || 'Failed to load doctor approval requests.');
    } finally {
      setLoading(false);
    }
  }, [selectedStatus, search]);

  useEffect(() => {
    fetchRequests();
  }, [fetchRequests]);

  const handleAction = async (id, actionFn, successFallback) => {
    setActionLoadingId(id);
    setBanner(null);
    try {
      const res = await actionFn();
      setBanner({ type: 'success', text: res?.message || successFallback });
      await fetchRequests();
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Operation failed.' });
    } finally {
      setActionLoadingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            Doctor Access Requests
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Review doctor registrations, approve or reject applications, and manage active doctor access.
          </p>
        </div>
        <Button variant="outline" size="sm" icon={RefreshCw} onClick={fetchRequests}>
          Refresh
        </Button>
      </div>

      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Status Filter Tabs & Search */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {STATUS_TABS.map((tab) => {
            const active = selectedStatus === tab;
            const countVal = tab === 'ALL' ? null : counts[tab] ?? 0;
            return (
              <button
                key={tab}
                onClick={() => setSelectedStatus(tab)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {tab}
                {countVal !== null && (
                  <span
                    className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] ${
                      active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {countVal}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by doctor name, email, specialty, or qualification..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
          />
        </div>
      </Card>

      {loading ? (
        <LoadingState message="Loading doctor applications..." />
      ) : error ? (
        <ErrorState message={error} onRetry={fetchRequests} />
      ) : requests.length === 0 ? (
        <Card className="p-10 text-center space-y-2">
          <Stethoscope className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-bold text-slate-700">No doctor requests found</p>
          <p className="text-xs text-slate-500">
            There are currently no doctor profiles matching status "{selectedStatus}".
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {requests.map((doc) => {
            const status = (doc.approvalStatus || 'APPROVED').toUpperCase();
            const isBusy = actionLoadingId === doc._id;
            return (
              <Card key={doc._id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-base font-extrabold text-slate-900">{doc.name}</h3>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                        STATUS_BADGE[status] || STATUS_BADGE.APPROVED
                      }`}
                    >
                      {status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">{doc.email} • {doc.location}</p>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 pt-1">
                    <span className="inline-flex items-center gap-1 font-semibold">
                      <Stethoscope className="w-3.5 h-3.5 text-teal-600" />
                      {doc.specialty}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Award className="w-3.5 h-3.5 text-blue-600" />
                      {doc.qualification} ({doc.experienceYears || 0} yrs)
                    </span>
                    <span className="inline-flex items-center gap-1 font-bold text-slate-900">
                      <IndianRupee className="w-3.5 h-3.5 text-emerald-600" />
                      ₹{doc.consultationFee ?? 'Auto'}
                    </span>
                    <span className="inline-flex items-center gap-1 text-slate-500">
                      <Clock className="w-3.5 h-3.5" />
                      Registered {new Date(doc.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  {doc.rejectionReason && (
                    <p className="text-xs text-rose-700 bg-rose-50 px-2.5 py-1 rounded-md border border-rose-100 inline-block">
                      Note: {doc.rejectionReason}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {status === 'PENDING' && (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        icon={CheckCircle2}
                        isLoading={isBusy}
                        onClick={() =>
                          handleAction(doc._id, () => approveDoctorRequest(doc._id), 'Doctor approved')
                        }
                      >
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        icon={XCircle}
                        isLoading={isBusy}
                        onClick={() => {
                          const reason = window.prompt('Enter rejection reason (optional):');
                          if (reason === null) return;
                          handleAction(doc._id, () => rejectDoctorRequest(doc._id, reason), 'Doctor rejected');
                        }}
                      >
                        Reject
                      </Button>
                    </>
                  )}

                  {status === 'APPROVED' && (
                    <Button
                      size="sm"
                      variant="outline"
                      icon={PauseCircle}
                      isLoading={isBusy}
                      onClick={() => {
                        const reason = window.prompt('Enter suspension reason (optional):');
                        if (reason === null) return;
                        handleAction(doc._id, () => suspendDoctorAccount(doc._id, reason), 'Doctor suspended');
                      }}
                    >
                      Suspend
                    </Button>
                  )}

                  {(status === 'SUSPENDED' || status === 'REJECTED') && (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={PlayCircle}
                      isLoading={isBusy}
                      onClick={() =>
                        handleAction(doc._id, () => reactivateDoctorAccount(doc._id), 'Doctor reactivated')
                      }
                    >
                      Reactivate
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default AdminDoctorRequestsPage;

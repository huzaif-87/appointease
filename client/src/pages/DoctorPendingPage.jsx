import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Clock, ShieldCheck, ArrowLeft, Stethoscope } from 'lucide-react';
import Card from '../components/common/Card';
import Button from '../components/common/Button';

export const DoctorPendingPage = () => {
  const location = useLocation();
  const state = location.state || {};
  const message =
    state.message ||
    'Your doctor registration has been submitted successfully. Your profile is awaiting administrator approval. You will be able to access the Doctor Portal once your account is approved.';

  return (
    <div className="max-w-lg mx-auto my-14 px-4">
      <Card className="p-8 text-center space-y-5 shadow-xl border-amber-200 bg-gradient-to-b from-amber-50/50 to-white">
        <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto shadow-xs">
          <Clock className="w-7 h-7" />
        </div>

        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold uppercase tracking-wider">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Pending Administrator Approval</span>
          </div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            Application Under Review
          </h1>
          {state.doctorName && (
            <p className="text-xs font-semibold text-slate-600">
              Applicant: {state.doctorName} {state.email ? `(${state.email})` : ''}
            </p>
          )}
          <p className="text-sm text-slate-600 leading-relaxed pt-1">
            {message}
          </p>
        </div>

        <div className="pt-3 flex flex-wrap items-center justify-center gap-3">
          <Link to="/">
            <Button variant="outline" size="sm" icon={ArrowLeft}>
              Return Home
            </Button>
          </Link>
          <Link to="/doctor/login">
            <Button variant="primary" size="sm" icon={Stethoscope}>
              Doctor Login
            </Button>
          </Link>
        </div>
      </Card>
    </div>
  );
};

export default DoctorPendingPage;

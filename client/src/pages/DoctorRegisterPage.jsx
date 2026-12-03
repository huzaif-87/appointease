import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Stethoscope,
  Mail,
  Lock,
  User,
  Phone,
  Award,
  MapPin,
  Briefcase,
  IndianRupee,
  AlertCircle,
  ArrowRight
} from 'lucide-react';
import Card from '../components/common/Card';
import Button from '../components/common/Button';
import Input from '../components/common/Input';
import { registerDoctor } from '../services/api';

const SPECIALTIES = [
  'General Medicine',
  'Cardiology',
  'Dermatology',
  'Orthopedics',
  'Pediatrics',
  'Neurology',
  'Dentistry',
  'Ophthalmology',
  'ENT',
  'Gynecology',
  'Psychiatry'
];

export const DoctorRegisterPage = () => {
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
    phone: '',
    specialty: 'General Medicine',
    qualification: '',
    experienceYears: '5',
    consultationFee: '',
    location: '',
    bio: ''
  });
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);

  const handleChange = (field) => (e) => {
    setFormData((prev) => ({ ...prev, [field]: e.target.value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!formData.name || !formData.email || !formData.password || !formData.qualification || !formData.location) {
      setErrorMessage('Please fill in all required doctor registration fields.');
      return;
    }

    if (formData.password.length < 6) {
      setErrorMessage('Password must be at least 6 characters long.');
      return;
    }

    setLoading(true);
    try {
      const payload = {
        name: formData.name.trim(),
        email: formData.email.trim(),
        password: formData.password,
        phone: formData.phone.trim(),
        specialty: formData.specialty,
        qualification: formData.qualification.trim(),
        experienceYears: Number(formData.experienceYears) || 0,
        location: formData.location.trim(),
        bio: formData.bio.trim()
      };

      if (formData.consultationFee !== '' && Number(formData.consultationFee) > 1) {
        payload.consultationFee = Number(formData.consultationFee);
      }

      const res = await registerDoctor(payload);
      navigate('/doctor/pending', {
        state: {
          message:
            res?.message ||
            'Your doctor registration has been submitted successfully. Your profile is awaiting administrator approval. You will be able to access the Doctor Portal once your account is approved.',
          email: formData.email.trim(),
          doctorName: formData.name.trim()
        }
      });
    } catch (err) {
      setErrorMessage(
        err?.message || 'Unable to submit doctor registration. Please verify your details and try again.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto my-10 px-4">
      <Card className="p-6 sm:p-8 space-y-6 shadow-xl border-slate-200">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto shadow-sm">
            <Stethoscope className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            Doctor Portal Registration
          </h1>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Submit your medical credentials for administrator verification. Portal access is enabled after approval.
          </p>
        </div>

        {errorMessage && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
            <p className="font-medium">{errorMessage}</p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Full Name *"
              type="text"
              placeholder="Dr. Ananya Rao"
              value={formData.name}
              onChange={handleChange('name')}
              icon={User}
              required
            />
            <Input
              label="Email Address *"
              type="email"
              placeholder="dr.ananya@appointease.com"
              value={formData.email}
              onChange={handleChange('email')}
              icon={Mail}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Password *"
              type="password"
              placeholder="Minimum 6 characters"
              value={formData.password}
              onChange={handleChange('password')}
              icon={Lock}
              required
            />
            <Input
              label="Mobile Number"
              type="tel"
              placeholder="9876543210"
              value={formData.phone}
              onChange={handleChange('phone')}
              icon={Phone}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                Medical Specialty *
              </label>
              <div className="relative">
                <Briefcase className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  value={formData.specialty}
                  onChange={handleChange('specialty')}
                  className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                >
                  {SPECIALTIES.map((spec) => (
                    <option key={spec} value={spec}>
                      {spec}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <Input
              label="Qualifications *"
              type="text"
              placeholder="MBBS, MD (Cardiology)"
              value={formData.qualification}
              onChange={handleChange('qualification')}
              icon={Award}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Input
              label="Experience (Years) *"
              type="number"
              min="0"
              max="70"
              value={formData.experienceYears}
              onChange={handleChange('experienceYears')}
              required
            />
            <Input
              label="Consultation Fee (₹)"
              type="number"
              min="50"
              step="50"
              placeholder="Auto (₹300–₹1000)"
              value={formData.consultationFee}
              onChange={handleChange('consultationFee')}
              icon={IndianRupee}
            />
            <Input
              label="City / Location *"
              type="text"
              placeholder="Bangalore"
              value={formData.location}
              onChange={handleChange('location')}
              icon={MapPin}
              required
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700">
              Clinical Bio (Optional)
            </label>
            <textarea
              rows={3}
              placeholder="Brief overview of your clinical experience and areas of expertise..."
              value={formData.bio}
              onChange={handleChange('bio')}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
            />
          </div>

          <Button
            type="submit"
            variant="primary"
            className="w-full justify-center py-2.5 shadow-md text-sm font-bold"
            isLoading={loading}
            icon={ArrowRight}
          >
            Submit Doctor Application
          </Button>
        </form>

        <div className="pt-2 border-t border-slate-100 text-center text-xs text-slate-500">
          <span>Already approved? </span>
          <Link to="/doctor/login" className="font-bold text-blue-600 hover:underline">
            Sign in to Doctor Portal
          </Link>
        </div>
      </Card>
    </div>
  );
};

export default DoctorRegisterPage;

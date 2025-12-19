import React, { useState, useEffect, useCallback } from "react";
import { TrendingUp, DollarSign, Hotel, ArrowLeft, Clock, CalendarClock } from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  BarChart,
  Bar
} from "recharts";

// Helper: Get promotion status (RED, ORANGE, or none)
function getPromotionStatus(action, currentTime) {
  if (!action) return { status: null, label: '', countdown: '' };

  const isTemp = action.isTemporary ||
                 action.summary?.toLowerCase().includes('hour') ||
                 action.summary?.toLowerCase().includes('temporary') ||
                 action.durationHours > 0;

  if (!isTemp) return { status: null, label: '', countdown: '' };

  const actionTime = new Date(action.time);
  const now = currentTime;

  // Calculate end time based on duration
  const durationMs = (action.durationHours || 1) * 60 * 60 * 1000;
  const endTime = new Date(actionTime.getTime() + durationMs);

  // Scheduled for future (ORANGE)
  if (actionTime > now) {
    const startsIn = actionTime - now;
    const daysUntil = Math.floor(startsIn / (1000 * 60 * 60 * 24));
    const hoursUntil = Math.floor((startsIn % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));

    let startLabel = '';
    if (daysUntil > 0) {
      startLabel = `Starts in ${daysUntil}d ${hoursUntil}h`;
    } else if (hoursUntil > 0) {
      startLabel = `Starts in ${hoursUntil}h`;
    } else {
      const minsUntil = Math.floor(startsIn / (1000 * 60));
      startLabel = `Starts in ${minsUntil}m`;
    }

    return {
      status: 'upcoming',
      label: 'Temporary promotion scheduled',
      countdown: startLabel,
      color: 'orange'
    };
  }

  // Currently active (RED)
  if (now >= actionTime && now < endTime) {
    const remaining = endTime - now;
    const hoursLeft = Math.floor(remaining / (1000 * 60 * 60));
    const minsLeft = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60));

    let countdownLabel = '';
    if (hoursLeft > 0) {
      countdownLabel = `Ends in ${hoursLeft}h ${minsLeft}m`;
    } else {
      countdownLabel = `Ends in ${minsLeft}m`;
    }

    return {
      status: 'active',
      label: 'Temporary promotion active',
      countdown: countdownLabel,
      color: 'red'
    };
  }

  // Recently completed within 24 hours (RED)
  const hoursSinceEnd = (now - endTime) / (1000 * 60 * 60);
  if (hoursSinceEnd <= 24 && hoursSinceEnd >= 0) {
    return {
      status: 'completed',
      label: 'Temporary promotion completed',
      countdown: `Ended ${Math.floor(hoursSinceEnd)}h ago`,
      color: 'red'
    };
  }

  // Historical (no color)
  return { status: 'historical', label: '', countdown: '', color: null };
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [currentTime, setCurrentTime] = useState(new Date());

  // Update current time every second
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Fetch data on mount and auto-refresh every 10 seconds
  useEffect(() => {
    fetchData();
    const refreshInterval = setInterval(() => {
      fetchData();
    }, 10000); // 10 seconds
    return () => clearInterval(refreshInterval);
  }, []);

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch("http://localhost:4001/api/copilot/dashboard/current-suggestions");
      const json = await res.json();
      setData(json);
    } catch {
      if (!data) {
        setData({
          metrics: { avgDailyRate: 285, occupancy: 78, revPAR: 222, totalRooms: 45, totalBooked: 35 },
          roomDetails: [],
          alerts: [],
          recentActions: []
        });
      }
    } finally {
      setLoading(false);
    }
  }, [data]);

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center">Loading…</div>;
  }

  const { metrics, roomDetails = [], alerts = [], recentActions = [] } = data;
  const { avgDailyRate, occupancy, revPAR, totalBooked, totalRooms } = metrics;

  // Separate actions into upcoming (ORANGE) and recent/active (RED or none)
  const upcomingActions = recentActions.filter(a => {
    const status = getPromotionStatus(a, currentTime);
    return status.status === 'upcoming';
  });

  const recentAndActiveActions = recentActions.filter(a => {
    const status = getPromotionStatus(a, currentTime);
    return status.status !== 'upcoming';
  });

  // Check if any room has active temporary pricing
  const getRoomPromotionStatus = (roomName) => {
    const roomActions = recentActions.filter(a =>
      a.roomType === roomName || a.summary?.includes(roomName)
    );
    for (const action of roomActions) {
      const status = getPromotionStatus(action, currentTime);
      if (status.color === 'red') return 'active';
      if (status.color === 'orange') return 'upcoming';
    }
    return null;
  };

  return (
    <div className="min-h-screen bg-gray-50">

      {/* HEADER */}
      <div className="bg-purple-700 text-white">
        <div className="w-full max-w-[1200px] mx-auto px-6 py-6 flex justify-between">
          <div className="flex items-center gap-4">
            <button onClick={() => navigate("/chat")}>
              <ArrowLeft />
            </button>
            <h1 className="text-3xl font-bold">🏨 Lily Hall Pricing Dashboard</h1>
          </div>
          <div className="text-right">
            <div className="text-sm">Current Time</div>
            <div className="text-2xl font-semibold">
              {currentTime.toLocaleTimeString()}
            </div>
          </div>
        </div>
      </div>

      {/* MAIN CONTAINER */}
      <div className="w-full max-w-[1200px] mx-auto px-6 py-8 space-y-6">

        {/* SECTION 1 — KPI */}
        <div className="bg-white border rounded-xl p-6 shadow">
          <h2 className="text-xl font-bold mb-4">Key Metrics</h2>
          <div className="grid grid-cols-5 gap-4">
            {[
              ["Avg Daily Rate", `$${avgDailyRate}`, DollarSign],
              ["Occupancy", `${occupancy}%`, TrendingUp],
              ["RevPAR", `$${revPAR}`, TrendingUp],
              ["Rooms Booked", `${totalBooked}/${totalRooms}`, Hotel],
              ["Cancellation Rate", `${metrics.cancellationRate ?? 5}%`, TrendingUp]
            ].map(([label, value, Icon], i) => (
              <div key={i} className="bg-gray-50 border rounded-lg p-4 text-center flex-1">
                <div className="flex justify-center mb-1">
                  <Icon size={18} className="text-purple-600" />
                </div>
                <div className="text-sm text-gray-600 mb-1">{label}</div>
                <div className="text-2xl font-bold">{value}</div>
              </div>
            ))}
          </div>
        </div>

        {/* SECTION 2 — ROOM OVERVIEW */}
        <div className="bg-white border rounded-xl p-6 shadow">
          <h2 className="text-xl font-bold mb-4">Room & Pricing Overview</h2>
          <div className="flex gap-4">
            {/* Alerts */}
            <div className="flex-1 bg-gray-50 border rounded-lg p-4 h-[340px] flex flex-col">
              <h3 className="font-semibold mb-3 text-center">Alerts</h3>
              <div className="flex-1 overflow-y-auto space-y-2">
                {alerts.length ? alerts.map((a, i) => (
                  <div key={i} className="bg-blue-50 border rounded p-3 text-sm">
                    <div className="font-semibold">{a.message}</div>
                    <div className="text-xs">{a.detail}</div>
                  </div>
                )) : <div className="text-center text-gray-400">No alerts</div>}
              </div>
            </div>

            {/* Rooms with promotion indicators */}
            <div className="flex-1 bg-gray-50 border rounded-lg p-4 h-[340px] flex flex-col">
              <h3 className="font-semibold mb-3 text-center">Rooms</h3>
              <div className="flex-1 overflow-y-auto space-y-2">
                {roomDetails.length ? roomDetails.map((r) => {
                  const promoStatus = getRoomPromotionStatus(r.name);
                  const bgClass = promoStatus === 'active' ? 'bg-red-50 border-red-300' :
                                  promoStatus === 'upcoming' ? 'bg-orange-50 border-orange-300' :
                                  'bg-white border-gray-200';
                  return (
                    <div key={r.name} className={`border rounded p-3 ${bgClass}`}>
                      <div className="flex justify-between items-start">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold">{r.name}</span>
                          {promoStatus === 'active' && (
                            <span className="text-xs bg-red-500 text-white px-1.5 py-0.5 rounded animate-pulse">ACTIVE</span>
                          )}
                          {promoStatus === 'upcoming' && (
                            <span className="text-xs bg-orange-500 text-white px-1.5 py-0.5 rounded">SCHEDULED</span>
                          )}
                        </div>
                        <span className={`font-semibold ${promoStatus === 'active' ? 'text-red-600' : promoStatus === 'upcoming' ? 'text-orange-600' : 'text-purple-600'}`}>
                          ${r.effectivePrice}
                        </span>
                      </div>
                      <div className="text-xs text-gray-600">
                        {r.occupancy}% • {r.bookedRooms}/{r.totalRooms}
                      </div>
                    </div>
                  );
                }) : <div className="text-center text-gray-400">No rooms</div>}
              </div>
            </div>

            {/* Recent Changes with RED/ORANGE indicators */}
            <div className="flex-1 bg-gray-50 border rounded-lg p-4 h-[340px] flex flex-col">
              <h3 className="font-semibold mb-3 flex justify-center gap-2">
                <Clock size={16} /> Recent Changes
              </h3>
              <div className="flex-1 overflow-y-auto space-y-2">
                {recentAndActiveActions.length ? recentAndActiveActions.map((a, i) => {
                  const promoStatus = getPromotionStatus(a, currentTime);
                  const isRed = promoStatus.color === 'red';
                  const bgClass = isRed ? 'bg-red-50 border-red-300' : 'bg-white border-gray-200';

                  return (
                    <div key={i} className={`border rounded p-3 text-sm ${bgClass}`}>
                      <div className="flex justify-between items-start mb-1">
                        <div className="text-xs text-gray-500">
                          {new Date(a.time).toLocaleString()}
                        </div>
                        {isRed && (
                          <span className={`text-xs text-white px-2 py-0.5 rounded ${promoStatus.status === 'active' ? 'bg-red-500 animate-pulse' : 'bg-red-400'}`}>
                            {promoStatus.status === 'active' ? 'ACTIVE' : 'COMPLETED'}
                          </span>
                        )}
                      </div>
                      <div className={`font-semibold mb-1 ${isRed ? 'text-red-700' : 'text-purple-700'}`}>
                        {a.action === 'applyTemporaryPricing' ? 'Temporary Pricing' : a.action}
                      </div>
                      {promoStatus.label && (
                        <div className={`text-xs font-medium mb-1 ${isRed ? 'text-red-600' : 'text-gray-600'}`}>
                          {promoStatus.label}
                        </div>
                      )}
                      {promoStatus.countdown && (
                        <div className={`text-xs font-semibold ${isRed ? 'text-red-500' : 'text-gray-500'}`}>
                          {promoStatus.countdown}
                        </div>
                      )}
                      {a.operatorName && (
                        <div className="text-xs text-gray-600 mt-1">By: {a.operatorName}</div>
                      )}
                      {a.summary && (
                        <div className="text-xs text-gray-700 line-clamp-2 mt-1">{a.summary}</div>
                      )}
                    </div>
                  );
                }) : <div className="text-center text-gray-400">No changes</div>}
              </div>
            </div>
          </div>
        </div>

        {/* SECTION 2.5 — UPCOMING PROMOTIONS (ORANGE) */}
        {upcomingActions.length > 0 && (
          <div className="bg-white border border-orange-200 rounded-xl p-6 shadow">
            <h2 className="text-xl font-bold mb-4 flex items-center gap-2 text-orange-700">
              <CalendarClock size={20} /> Upcoming Promotions
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {upcomingActions.map((a, i) => {
                const promoStatus = getPromotionStatus(a, currentTime);
                return (
                  <div key={i} className="bg-orange-50 border border-orange-300 rounded-lg p-4">
                    <div className="flex justify-between items-start mb-2">
                      <span className="text-xs bg-orange-500 text-white px-2 py-0.5 rounded">
                        SCHEDULED
                      </span>
                      <span className="text-xs text-orange-600 font-semibold">
                        {promoStatus.countdown}
                      </span>
                    </div>
                    <div className="font-semibold text-orange-800 mb-1">
                      {a.action === 'applyTemporaryPricing' ? 'Temporary Pricing' : a.action}
                    </div>
                    <div className="text-xs text-orange-600 mb-2">
                      {promoStatus.label}
                    </div>
                    {a.roomType && (
                      <div className="text-sm font-medium text-gray-700">
                        Room: {a.roomType}
                      </div>
                    )}
                    {a.summary && (
                      <div className="text-xs text-gray-600 mt-2 line-clamp-2">{a.summary}</div>
                    )}
                    <div className="text-xs text-gray-500 mt-2">
                      Scheduled: {new Date(a.time).toLocaleString()}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* SECTION 3 — CHART */}
        <div className="bg-white border rounded-xl p-6 shadow">
          <h2 className="text-xl font-bold mb-4">Price vs Occupancy by Room Type</h2>
          <div className="h-72">
            {roomDetails.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={roomDetails.map(r => ({
                    name: r.name,
                    price: r.effectivePrice,
                    occupancy: r.occupancy
                  }))}
                  margin={{ top: 20, right: 30, left: 20, bottom: 60 }}
                >
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    dataKey="name"
                    angle={-45}
                    textAnchor="end"
                    interval={0}
                    height={80}
                    tick={{ fontSize: 12 }}
                  />
                  <YAxis yAxisId="left" orientation="left" stroke="#8b5cf6" label={{ value: 'Price ($)', angle: -90, position: 'insideLeft' }} />
                  <YAxis yAxisId="right" orientation="right" stroke="#10b981" label={{ value: 'Occupancy (%)', angle: 90, position: 'insideRight' }} />
                  <Tooltip
                    formatter={(value, name) => [
                      name === 'price' ? `$${value}` : `${value}%`,
                      name === 'price' ? 'Price' : 'Occupancy'
                    ]}
                  />
                  <Legend />
                  <Bar yAxisId="left" dataKey="price" fill="#8b5cf6" name="Price ($)" radius={[4, 4, 0, 0]} />
                  <Bar yAxisId="right" dataKey="occupancy" fill="#10b981" name="Occupancy (%)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-gray-400">
                No room data available
              </div>
            )}
          </div>
        </div>

        {/* LEGEND */}
        <div className="bg-white border rounded-xl p-4 shadow">
          <div className="flex items-center justify-center gap-8 text-sm">
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-red-500 rounded animate-pulse"></div>
              <span className="text-gray-700">Active Temporary Promotion (RED)</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-red-400 rounded"></div>
              <span className="text-gray-700">Recently Completed (within 24h)</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-orange-500 rounded"></div>
              <span className="text-gray-700">Scheduled/Upcoming (ORANGE)</span>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}

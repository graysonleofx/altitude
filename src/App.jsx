import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownUp, ArrowLeft, ArrowRight, ArrowUpRight, Bell, Check, CircleHelp,
  Clock3, Compass, Globe2, Headphones, LockKeyhole, Luggage, Menu, Plane,
  Search, ShieldCheck, Sparkles, X,
} from 'lucide-react';
import { supabase } from './supabase';
import { searchAirlines, searchAirports, trackFlight as fetchFlightTracking } from './services/aviation';
import { flightInventoryProvider } from './services/flightInventory';
import { startFlightCheckout } from './services/payments';

const navItems = [
  ['Home', 'home'],
  ['Book flights', 'book'],
  ['Flight status', 'status'],
  ['My bookings', 'bookings'],
];

const locations = [
  { code: 'JFK', city: 'New York', airport: 'John F. Kennedy International' },
  { code: 'LHR', city: 'London', airport: 'Heathrow Airport' },
  { code: 'CDG', city: 'Paris', airport: 'Charles de Gaulle Airport' },
  { code: 'DXB', city: 'Dubai', airport: 'Dubai International' },
  { code: 'NRT', city: 'Tokyo', airport: 'Narita International' },
  { code: 'SIN', city: 'Singapore', airport: 'Changi Airport' },
  { code: 'LOS', city: 'Lagos', airport: 'Murtala Muhammed International' },
  { code: 'AMS', city: 'Amsterdam', airport: 'Amsterdam Airport Schiphol' },
];

const defaultAirport = (code) => {
  const location = locations.find((item) => item.code === code);
  return {
    iataCode: location.code,
    city: location.city,
    name: location.airport,
    countryCode: null,
  };
};

const today = new Date();
const dateValue = (offset) => {
  const date = new Date(today);
  date.setDate(date.getDate() + offset);
  return date.toISOString().slice(0, 10);
};
const prettyDate = (value) => new Intl.DateTimeFormat('en', {
  day: 'numeric', month: 'short', year: 'numeric',
  timeZone: 'UTC',
}).format(new Date(`${value}T12:00:00Z`));

function App() {
  const [page, setPage] = useState('home');
  const [menuOpen, setMenuOpen] = useState(false);
  const [tripType, setTripType] = useState('roundtrip');
  const [origin, setOrigin] = useState(() => defaultAirport('JFK'));
  const [destination, setDestination] = useState(() => defaultAirport('LHR'));
  const [depart, setDepart] = useState(dateValue(14));
  const [returnDate, setReturnDate] = useState(dateValue(21));
  const [passengers, setPassengers] = useState('1');
  const [cabin, setCabin] = useState('Economy');
  const [searchMessage, setSearchMessage] = useState('');
  const [flightResults, setFlightResults] = useState([]);
  const [flightSearchId, setFlightSearchId] = useState(null);
  const [resultsMessage, setResultsMessage] = useState('');
  const [resultsLoading, setResultsLoading] = useState(false);
  const [selectedOffer, setSelectedOffer] = useState(null);
  const [checkoutMessage, setCheckoutMessage] = useState('');
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const checkoutKeyRef = useRef(null);
  const [statusForm, setStatusForm] = useState({ airlineCode: '', flightNumber: '', flightDate: dateValue(0) });
  const [statusResult, setStatusResult] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [statusLoading, setStatusLoading] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [authMode, setAuthMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMessage, setAuthMessage] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [user, setUser] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [bookingsMessage, setBookingsMessage] = useState('');
  const [adminRole, setAdminRole] = useState(null);
  const [adminRoleError, setAdminRoleError] = useState('');
  const [adminData, setAdminData] = useState(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState('');
  const [adminSearchInput, setAdminSearchInput] = useState('');
  const [adminSearch, setAdminSearch] = useState('');
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!supabase) return undefined;
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) setToast(error.message);
      setUser(data.session?.user ?? null);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setAccountOpen(false);
      if (session?.user) setPage('bookings');
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    setAdminRole(null);
    setAdminRoleError('');
    if (!user || !supabase) return undefined;
    let active = true;
    supabase.from('admin_users')
      .select('role')
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) setAdminRoleError(error.message);
        else setAdminRole(data?.role ?? null);
      })
      .catch((error) => {
        if (active) setAdminRoleError(error instanceof Error ? error.message : 'The administrator role could not be checked.');
      });
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (!toast) return undefined;
    const timeout = window.setTimeout(() => setToast(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    const checkoutState = new URLSearchParams(window.location.search).get('checkout');
    if (checkoutState === 'returned') {
      setPage('bookings');
      setToast('Checkout returned. Payment and reservation status are confirmed only after the signed Suby webhook is verified.');
    } else if (checkoutState === 'cancelled') {
      setPage('bookings');
      setToast('Checkout was closed. No payment success is assumed; check the booking status before trying again.');
    }
  }, []);

  useEffect(() => {
    if (page !== 'bookings' || !user || !supabase) return;
    let active = true;
    let attempts = 0;
    const shouldPoll = new URLSearchParams(window.location.search).get('checkout') === 'returned';
    setBookingsMessage('');
    const refreshBookings = () => {
      supabase.from('bookings')
        .select('id, booking_reference, status, payment_status, total_amount, currency, created_at, origin_iata, destination_iata, departure_date, provider_mode, ticket_status, reservation_error')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .then(({ data, error }) => {
          if (!active) return;
          if (error) setBookingsMessage(error.message);
          else setBookings(data ?? []);
        });
    };
    refreshBookings();
    const refreshTimer = shouldPoll ? window.setInterval(() => {
      attempts += 1;
      refreshBookings();
      if (attempts >= 12) window.clearInterval(refreshTimer);
    }, 2500) : null;
    return () => {
      active = false;
      if (refreshTimer) window.clearInterval(refreshTimer);
    };
  }, [page, user]);

  useEffect(() => {
    if (page !== 'admin' || adminRole !== 'admin' || !user || !supabase) return undefined;
    let active = true;
    setAdminLoading(true);
    setAdminError('');
    const bookingQuery = supabase.from('bookings')
      .select('id, booking_reference, user_id, origin_iata, destination_iata, departure_date, status, payment_status, currency, total_amount, provider_booking_id, provider_mode, ticket_status, reservation_error, created_at')
      .order('created_at', { ascending: false })
      .limit(50);
    const searchText = adminSearch.trim();
    if (searchText) bookingQuery.ilike('booking_reference', `%${searchText}%`);

    Promise.all([
      supabase.rpc('get_admin_dashboard_stats'),
      bookingQuery,
      supabase.from('flight_searches')
        .select('id, user_id, origin_iata, destination_iata, departure_date, return_date, passenger_count, cabin_class, source, result_count, status, error_code, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase.from('payment_transactions')
        .select('id, booking_id, provider, provider_payment_id, status, currency, amount, paid_at, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase.from('flight_tracking')
        .select('id, provider, provider_flight_id, flight_date, airline, airline_iata, departure_iata, arrival_iata, status, scheduled_departure, estimated_departure, scheduled_arrival, estimated_arrival, departure_delay_minutes, arrival_delay_minutes, departure_terminal, departure_gate, arrival_terminal, arrival_gate, baggage_carousel, reported_at')
        .order('reported_at', { ascending: false })
        .limit(50),
      supabase.from('tickets')
        .select('id, booking_id, ticket_number, seat_number, issued_at, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase.from('audit_logs')
        .select('id, actor_id, action, entity_type, entity_id, details, created_at')
        .order('created_at', { ascending: false })
        .limit(25),
    ]).then((results) => {
      if (!active) return;
      const errors = results.filter((result) => result.error).map((result) => result.error.message);
      if (errors.length) {
        setAdminError(`Some admin data could not be loaded: ${errors.join(' · ')}`);
        return;
      }
      setAdminData({
        stats: results[0].data,
        bookings: results[1].data ?? [],
        searches: results[2].data ?? [],
        payments: results[3].data ?? [],
        tracking: results[4].data ?? [],
        tickets: results[5].data ?? [],
        auditLogs: results[6].data ?? [],
      });
    }).catch((error) => {
      if (active) setAdminError(error instanceof Error ? error.message : 'The admin dashboard could not be loaded.');
    }).finally(() => {
      if (active) setAdminLoading(false);
    });
    return () => { active = false; };
  }, [page, adminRole, adminSearch, user]);

  function navigate(nextPage) {
    setPage(nextPage);
    setMenuOpen(false);
    setSearchMessage('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function searchFlights(event) {
    event.preventDefault();
    if (!/^[A-Z0-9]{3}$/.test(origin.iataCode) || !/^[A-Z0-9]{3}$/.test(destination.iataCode)) {
      setSearchMessage('Choose an airport from the AirLabs suggestions for both locations.');
      return;
    }
    if (origin.iataCode === destination.iataCode) {
      setSearchMessage('Choose two different airports to continue.');
      return;
    }
    if (tripType === 'roundtrip' && returnDate < depart) {
      setSearchMessage('Your return date must be on or after your departure date.');
      return;
    }
    navigate('results');
    setSearchMessage('');
    setResultsMessage('');
    setFlightResults([]);
    setFlightSearchId(null);
    setResultsLoading(true);
    try {
      const slices = [{
        origin: origin.iataCode,
        destination: destination.iataCode,
        departureDate: depart,
      }];
      if (tripType === 'roundtrip') {
        slices.push({
          origin: destination.iataCode,
          destination: origin.iataCode,
          departureDate: returnDate,
        });
      }
      const result = await flightInventoryProvider.searchOffers({
        slices,
        passengerCount: Number(passengers),
        cabinClass: cabin,
      });
      setFlightResults(result.offers ?? []);
      setFlightSearchId(result.searchId ?? null);
      setSelectedOffer(null);
      if (!result.offers?.length) setResultsMessage('Duffel test mode returned no offers for this route and date. Try different dates or airports.');
      else setResultsMessage('These are provider-returned Duffel test offers. They are for integration testing only and cannot be used for real travel.');
    } catch (error) {
      setResultsMessage(error instanceof Error ? error.message : 'Duffel test offers could not be retrieved.');
    } finally {
      setResultsLoading(false);
    }
  }

  async function chooseOffer(offer) {
    if (!user) {
      setResultsMessage('Sign in, then run this search again to securely attach an offer to your account before checkout.');
      setToast('Sign in to continue with the sandbox checkout.');
      setAccountOpen(true);
      return;
    }
    if (!flightSearchId) {
      setResultsMessage('Run this search again while signed in so the offer can be securely attached to your account before checkout.');
      return;
    }
    setResultsMessage('');
    setCheckoutMessage('');
    setResultsLoading(true);
    try {
      const result = await flightInventoryProvider.verifyPrice(offer.id);
      const latest = result.offer;
      if (latest.totalAmount !== offer.totalAmount || latest.currency !== offer.currency) {
        setFlightResults((current) => current.map((item) => item.id === latest.id ? latest : item));
        setResultsMessage(`The provider price changed to ${latest.currency} ${latest.totalAmount}. Review it and select the offer again to continue.`);
        return;
      }
      checkoutKeyRef.current = null;
      setSelectedOffer(latest);
    } catch (error) {
      setResultsMessage(error instanceof Error ? error.message : 'The selected offer could not be re-verified.');
    } finally {
      setResultsLoading(false);
    }
  }

  async function beginSubyCheckout(passengerDetails) {
    if (!selectedOffer || !supabase) {
      setCheckoutMessage('Sign in before starting checkout.');
      return;
    }
    setCheckoutLoading(true);
    setCheckoutMessage('');
    try {
      if (!checkoutKeyRef.current) checkoutKeyRef.current = window.crypto.randomUUID();
      const data = await startFlightCheckout({
        offerId: selectedOffer.id,
        searchId: flightSearchId,
        expectedAmount: selectedOffer.totalAmount,
        expectedCurrency: selectedOffer.currency,
        idempotencyKey: checkoutKeyRef.current,
        ...passengerDetails,
      });
      const checkoutUrl = new URL(data?.url);
      if (checkoutUrl.protocol !== 'https:' || !(checkoutUrl.hostname === 'suby.fi' || checkoutUrl.hostname.endsWith('.suby.fi'))) {
        throw new Error('Suby returned an unexpected hosted checkout address. For your security, checkout was not opened.');
      }
      window.location.assign(checkoutUrl.toString());
    } catch (error) {
      if (error?.code === 'PRICE_CHANGED') {
        try {
          const latest = await flightInventoryProvider.verifyPrice(selectedOffer.id);
          setFlightResults((current) => current.map((item) => item.id === latest.offer.id ? latest.offer : item));
          setResultsMessage(`The provider price changed to ${latest.offer.currency} ${latest.offer.totalAmount}. Review the refreshed offer and select it again.`);
          setSelectedOffer(null);
          return;
        } catch (refreshError) {
          setSelectedOffer(null);
          setResultsMessage(refreshError instanceof Error ? refreshError.message : 'The updated offer could not be retrieved.');
          return;
        }
      }
      setCheckoutMessage(error instanceof Error ? error.message : 'The secure checkout could not be started.');
    } finally {
      setCheckoutLoading(false);
    }
  }

  async function trackFlight(event) {
    event.preventDefault();
    const airlineCode = statusForm.airlineCode.trim().toUpperCase();
    const flightNumber = statusForm.flightNumber.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,3}$/.test(airlineCode) || !/^\d{1,4}[A-Z]?$/.test(flightNumber)) {
      setStatusMessage('Enter a valid airline IATA code and numeric flight number, such as BA and 123.');
      setStatusResult(null);
      return;
    }
    setStatusLoading(true);
    setStatusMessage('');
    setStatusResult(null);
    try {
      const result = await fetchFlightTracking({
        airlineCode,
        flightNumber,
        flightDate: statusForm.flightDate,
      });
      if (result.flight) setStatusResult(result.flight);
      else setStatusMessage(result.message || 'No matching flight was found. Verify the airline code, flight number, and departure date.');
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Flight information could not be retrieved. Please try again later.');
    } finally {
      setStatusLoading(false);
    }
  }

  async function submitAuth(event) {
    event.preventDefault();
    setAuthMessage('');
    if (!supabase) {
      setAuthMessage('Customer accounts are not configured yet. Add the Supabase URL and public anon key to your local environment.');
      return;
    }
    setAuthLoading(true);
    try {
      const action = authMode === 'signup'
        ? supabase.auth.signUp({ email, password })
        : supabase.auth.signInWithPassword({ email, password });
      const { error, data } = await action;
      if (error) setAuthMessage(error.message);
      else if (authMode === 'signup' && !data.session) setAuthMessage('Check your email to confirm your account, then sign in.');
      else setAuthMessage('Signed in successfully.');
    } catch (error) {
      setAuthMessage(error instanceof Error ? error.message : 'Account request failed. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  }

  async function signOut() {
    const { error } = await supabase.auth.signOut();
    if (error) setToast(`Sign out failed: ${error.message}`);
    else {
      setBookings([]);
      setPage('home');
      setToast('You are signed out.');
    }
  }

  const originLocation = origin;
  const destinationLocation = destination;

  return (
    <div className="site-shell">
      <header className="site-header">
        <a className="brand" href="#home" onClick={(event) => { event.preventDefault(); navigate('home'); }} aria-label="Altitude home">
          <span className="brand-mark"><Plane size={19} strokeWidth={2.4} /></span>
          <span>altitude<span className="brand-period">.</span></span>
        </a>
        <nav className={`primary-nav${menuOpen ? ' is-open' : ''}`} aria-label="Main navigation">
          {(adminRole === 'admin' ? [...navItems, ['Admin', 'admin']] : navItems).map(([label, key]) => (
            <button key={key} className={`nav-link${page === key ? ' active' : ''}`} onClick={() => key === 'bookings' && !user ? setAccountOpen(true) : navigate(key)}>{label}</button>
          ))}
          <button className="nav-link nav-extra" onClick={() => navigate('about')}>About us</button>
          <button className="nav-link nav-extra" onClick={() => navigate('contact')}>Contact</button>
          <div className="mobile-nav-actions">
            <button className="button button-navy mobile-account" onClick={() => user ? signOut() : setAccountOpen(true)}>{user ? 'Sign out' : 'Sign in'}</button>
          </div>
        </nav>
        <div className="header-actions">
          <button className="icon-button notification-button" aria-label="Notifications" onClick={() => setToast('Flight alerts will be available once verified bookings and notifications are connected.')}><Bell size={18} /><span className="notification-dot" /></button>
          {user ? <button className="button button-outline header-account" onClick={signOut}>Sign out</button> : <button className="button button-navy header-account" onClick={() => setAccountOpen(true)}>Sign in <ArrowUpRight size={15} /></button>}
          <button className="menu-toggle" aria-label={menuOpen ? 'Close menu' : 'Open menu'} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <X size={22} /> : <Menu size={22} />}</button>
        </div>
      </header>

      <main>
        {page === 'home' && (
          <>
            <section className="hero">
              <div className="hero-photo" />
              <div className="hero-shade" />
              <div className="hero-content">
                <div className="eyebrow hero-eyebrow"><span className="eyebrow-line" />THOUGHTFUL TRAVEL STARTS HERE</div>
                <h1>Your journey<br />begins <span>here.</span></h1>
                <p>Find your next destination. We’ll help you get there with a little more ease, and a lot more inspiration.</p>
                <button className="hero-cta" onClick={() => { navigate('book'); document.getElementById('flight-search')?.scrollIntoView({ behavior: 'smooth' }); }}>Plan your next trip <ArrowRight size={16} /></button>
              </div>
              <div className="hero-caption"><span className="caption-dot" /> MADE FOR THE WAY YOU WANT TO TRAVEL</div>
              <div className="hero-index">AL <span>/ 01</span></div>
            </section>

            <section className="search-wrap" id="flight-search">
              <div className="booking-tabs">
                <button className={`booking-tab${page === 'home' || page === 'book' ? ' selected' : ''}`} onClick={() => navigate('book')}><Plane size={16} /> Flights</button>
                <button className="booking-tab booking-tab-muted" onClick={() => navigate('status')}><Clock3 size={16} /> Flight status</button>
                <span className="booking-assurance"><ShieldCheck size={15} /> Your trip, your way</span>
              </div>
              <FlightSearchForm {...{
                tripType, setTripType, origin, setOrigin, destination, setDestination,
                depart, setDepart, returnDate, setReturnDate, passengers, setPassengers,
                cabin, setCabin, onSubmit: searchFlights, searchMessage, searching: resultsLoading,
              }} />
            </section>
            <section className="intro-section content-width">
              <div className="intro-heading">
                <div className="eyebrow"><span className="eyebrow-line eyebrow-line-blue" />A LITTLE MORE ALTITUDE</div>
                <h2>Travel well.<br /><span>Feel the difference.</span></h2>
              </div>
              <p className="intro-copy">A great trip is about more than getting there. It’s about having the right details in the right place, before you need them.</p>
              <div className="feature-grid">
                <Feature icon={<Compass size={20} />} number="01" title="Made for your plans" text="A straightforward place to shape your journey around what matters to you." />
                <Feature icon={<Sparkles size={20} />} number="02" title="The details, considered" text="Clear trip information and a calmer way to keep all the moving parts together." />
                <Feature icon={<Globe2 size={20} />} number="03" title="Ready for takeoff" text="From the first search to a live flight update, every step has a place." />
              </div>
            </section>
            <section className="tracking-banner">
              <div className="tracking-inner">
                <div>
                  <div className="eyebrow"><span className="eyebrow-line" />GOOD TO KNOW, AS IT HAPPENS</div>
                  <h2>Follow your flight,<br /><span>not just the plan.</span></h2>
                  <p>Check a flight’s latest reported status with departure details, arrival information, and more, all in one place.</p>
                  <button className="button button-light" onClick={() => navigate('status')}>Check flight status <ArrowRight size={16} /></button>
                </div>
                <div className="tracking-card">
                  <div className="tracking-card-top"><span><span className="status-green-dot" /> LIVE STATUS LOOKUP</span><span className="tracking-brand">AT / 01</span></div>
                  <div className="tracking-route"><div><strong>JFK</strong><small>New York</small></div><div className="route-flight"><span /><Plane size={18} /><span /></div><div className="route-end"><strong>LHR</strong><small>London</small></div></div>
                  <div className="tracking-card-bottom"><span>See real flight information</span><button aria-label="Open flight status" onClick={() => navigate('status')}><ArrowUpRight size={17} /></button></div>
                  <div className="tracking-card-note">Route artwork is illustrative. No live flight data shown.</div>
                </div>
              </div>
            </section>
            <section className="closing-cta content-width">
              <div><div className="eyebrow"><span className="eyebrow-line eyebrow-line-blue" />WHERE WILL YOU GO?</div><h2>There’s a lot of world<br />out there.</h2></div>
              <button className="button button-navy" onClick={() => { navigate('book'); window.setTimeout(() => document.getElementById('flight-search')?.scrollIntoView({ behavior: 'smooth' }), 0); }}>Start exploring <ArrowRight size={16} /></button>
            </section>
          </>
        )}

        {page === 'book' && (
          <section className="inner-page content-width">
            <PageIntro eyebrow="A BETTER WAY TO GET THERE" title={<>A good trip starts<br /><span>with a good plan.</span></>} text="Tell us where you’re headed and we’ll help you explore your options." />
            <div className="inner-search"><div className="inner-search-heading"><span className="section-icon"><Plane size={17} /></span><div><strong>Find your flight</strong><span>Choose your route and travel dates</span></div></div>
              <FlightSearchForm {...{
                tripType, setTripType, origin, setOrigin, destination, setDestination,
                depart, setDepart, returnDate, setReturnDate, passengers, setPassengers,
                cabin, setCabin, onSubmit: searchFlights, searchMessage, searching: resultsLoading,
              }} />
            </div>
            <div className="honest-note"><ShieldCheck size={18} /><span><strong>Duffel sandbox fares are connected.</strong> Prices are returned by Duffel's test inventory and are not real travel offers. Sandbox checkouts do not charge real cards or issue real tickets.</span></div>
          </section>
        )}

        {page === 'results' && (
          <section className="inner-page content-width results-page">
            <button className="back-link" onClick={() => navigate('book')}><ArrowLeft size={16} /> Edit search</button>
            <PageIntro eyebrow="FLIGHT SEARCH" title={<>Your next flight,<br /><span>at a glance.</span></>} text={`${originLocation.city || originLocation.name} (${originLocation.iataCode}) to ${destinationLocation.city || destinationLocation.name} (${destinationLocation.iataCode}) · ${prettyDate(depart)}${tripType === 'roundtrip' ? ` – ${prettyDate(returnDate)}` : ''} · ${passengers} traveller${passengers === '1' ? '' : 's'} · ${cabin}`} />
            <div className="results-notice" aria-live="polite">
              <div className="results-notice-icon">{resultsLoading ? <span className="spinner" /> : <Search size={20} />}</div>
              <div><strong>{resultsLoading ? 'Searching Duffel test inventory…' : 'Duffel TEST MODE · not real travel'}</strong><p>{resultsMessage || 'These provider-returned prices and itineraries are test data. They are not valid for travel and do not guarantee real-world availability.'}</p></div>
            </div>
            {flightResults.length > 0 && <div className="schedule-results">{flightResults.map((offer) => <DuffelOfferCard key={offer.id} offer={offer} onSelect={chooseOffer} loading={resultsLoading} />)}</div>}
            {selectedOffer && <TestCheckoutDialog
              offer={selectedOffer}
              userEmail={user?.email ?? ''}
              message={checkoutMessage}
              loading={checkoutLoading}
              onClose={() => { setSelectedOffer(null); setCheckoutMessage(''); }}
              onSubmit={beginSubyCheckout}
            />}
            <div className="results-assurance"><ShieldCheck size={17} /><span>TEST MODE ONLY: Duffel test offers and Suby sandbox payments cannot book real travel. No live payment, confirmed airline ticket, or live inventory is available.</span></div>
          </section>
        )}

        {page === 'status' && (
          <section className="inner-page content-width status-page">
            <PageIntro eyebrow="TRAVEL WITH THE LATEST DETAILS" title={<>Know before<br /><span>you go.</span></>} text="Look up a flight to check the latest available departure and arrival information." />
            <form className="status-search" onSubmit={trackFlight}>
              <AirlineCodeField value={statusForm.airlineCode} onChange={(airlineCode) => setStatusForm({ ...statusForm, airlineCode })} />
              <label className="field-group"><span>Flight number</span><div className="input-with-icon"><Plane size={17} /><input required autoComplete="off" placeholder="e.g. 123" maxLength={5} inputMode="numeric" value={statusForm.flightNumber} onChange={(event) => setStatusForm({ ...statusForm, flightNumber: event.target.value.replace(/\s+/g, '') })} /></div></label>
              <label className="field-group"><span>Departure date</span><div className="input-with-icon"><Clock3 size={17} /><input required type="date" value={statusForm.flightDate} onChange={(event) => setStatusForm({ ...statusForm, flightDate: event.target.value })} /></div></label>
              <button className="button button-navy status-submit" disabled={statusLoading}>{statusLoading ? <span className="spinner spinner-light" /> : <Search size={16} />} {statusLoading ? 'Checking' : 'Find flight'}</button>
              {statusMessage && <p className="form-message" role="alert">{statusMessage}</p>}
            </form>
            {statusResult && <FlightStatusCard flight={statusResult} />}
            <div className="status-disclaimer"><CircleHelp size={17} /><span>Flight information comes from an external aviation data provider and may not reflect the airline’s latest updates. Always confirm time-critical details directly with your airline.</span></div>
          </section>
        )}

        {page === 'bookings' && (
          <section className="inner-page content-width dashboard-page">
            <PageIntro eyebrow="YOUR TRAVEL, ALL TOGETHER" title={<>Welcome to<br /><span>your trips.</span></>} text={user ? `Signed in as ${user.email}. Your verified reservations will be listed here.` : 'Sign in to review your upcoming trips, booking details, and travel updates.'} />
            {!user ? <div className="empty-dashboard"><span className="section-icon"><Luggage size={20} /></span><h3>Your trips have a place here.</h3><p>Sign in to see your confirmed bookings and keep your travel details close.</p><button className="button button-navy" onClick={() => setAccountOpen(true)}>Sign in to your account <ArrowRight size={16} /></button></div>
              : bookingsMessage ? <div className="inline-error" role="alert">{bookingsMessage}</div>
                : bookings.length ? <div className="booking-list">{bookings.map((booking) => <article className="booking-card" key={booking.id}><div className="booking-card-top"><span className="booking-reference">REFERENCE · {booking.booking_reference || 'Pending'}</span><span className="booking-state">{booking.status}</span></div><div className="booking-card-route"><strong>{booking.origin_iata || '—'}</strong><ArrowRight size={18} /><strong>{booking.destination_iata || '—'}</strong></div><div className="booking-card-details"><span>{booking.departure_date || 'Travel date pending'}</span><span>{booking.payment_status || 'Payment pending'}</span><span>{booking.total_amount != null ? `${booking.currency || ''} ${booking.total_amount}` : 'Total pending'}</span></div>{booking.provider_mode === 'test' && <p className="booking-test-warning">Sandbox test reservation only · not valid for travel · no real ticket issued</p>}{booking.reservation_error && <p className="inline-error" role="alert">{booking.status === 'pending' ? 'Reservation status needs verification: ' : 'Reservation test failed: '}{booking.reservation_error}</p>}</article>)}</div>
                  : <div className="empty-dashboard"><span className="section-icon"><Luggage size={20} /></span><h3>No trips just yet.</h3><p>When you make a booking with a connected airline provider, it will be ready for you here.</p><button className="button button-navy" onClick={() => navigate('book')}>Explore flights <ArrowRight size={16} /></button></div>}
            {user && <button className="text-action sign-out-action" onClick={signOut}>Sign out</button>}
          </section>
        )}

        {page === 'admin' && (
          <section className="inner-page content-width admin-page">
            <PageIntro eyebrow="OPERATIONS OVERVIEW" title={<>Flight operations,<br /><span>at a glance.</span></>} text="Review customer searches, reservations, payment records, tracking updates, ticket issuance, and the audit trail." />
            {!user ? <div className="inline-error" role="alert">Sign in with an authorized administrator account to continue.</div>
              : adminRoleError ? <div className="inline-error" role="alert">Administrator access could not be verified: {adminRoleError}</div>
                : adminRole !== 'admin' ? <div className="inline-error" role="alert">You do not have administrator access.</div>
                  : adminLoading ? <div className="admin-loading"><span className="spinner" /> Loading verified admin records…</div>
                    : adminError ? <div className="inline-error" role="alert">{adminError}</div>
                      : adminData && <>
                        <div className="admin-stat-grid">
                          <AdminStat label="Total bookings" value={adminData.stats?.total_bookings ?? 0} />
                          <AdminStat label="Confirmed reservations" value={adminData.stats?.confirmed_bookings ?? 0} />
                          <AdminStat label="Pending payments" value={adminData.stats?.pending_payments ?? 0} />
                          <AdminStat label="Failed payments" value={adminData.stats?.failed_payments ?? 0} />
                          <AdminStat label="Customers" value={adminData.stats?.customers ?? 0} />
                          <AdminStat label="Verified revenue" value={Object.entries(adminData.stats?.revenue_by_currency ?? {}).map(([currency, amount]) => `${currency} ${Number(amount).toFixed(2)}`).join(' · ') || '—'} />
                        </div>
                        <form className="admin-booking-search" onSubmit={(event) => { event.preventDefault(); setAdminSearch(adminSearchInput.trim()); }}>
                          <label className="field-group"><span>Search by booking reference</span><input className="plain-input" value={adminSearchInput} onChange={(event) => setAdminSearchInput(event.target.value)} placeholder="Enter a booking reference" /></label>
                          <button className="button button-navy" type="submit"><Search size={15} /> Search bookings</button>
                          {adminSearch && <button className="text-action" type="button" onClick={() => { setAdminSearchInput(''); setAdminSearch(''); }}>Clear search</button>}
                        </form>
                        <div className="admin-panels">
                          <AdminTable title="Customer bookings" emptyText="No bookings found." columns={[
                            ['Reference', (row) => row.booking_reference || 'Pending'],
                            ['Route', (row) => `${row.origin_iata || '—'} → ${row.destination_iata || '—'}`],
                            ['Travel date', (row) => row.departure_date || '—'],
                            ['Reservation', (row) => row.status],
                            ['Payment', (row) => row.payment_status],
                            ['Total', (row) => row.total_amount == null ? '—' : `${row.currency || ''} ${row.total_amount}`],
                            ['Mode / ticket', (row) => `${row.provider_mode || '—'} · ${row.ticket_status || '—'}`],
                            ['Reservation error', (row) => row.reservation_error || '—'],
                          ]} rows={adminData.bookings} />
                          <AdminTable title="Recent flight searches" emptyText="No authenticated customer searches recorded." columns={[
                            ['Customer', (row) => row.user_id],
                            ['Route', (row) => `${row.origin_iata} → ${row.destination_iata}`],
                            ['Departure', (row) => row.departure_date],
                            ['Travellers', (row) => row.passenger_count],
                            ['Provider / results', (row) => `${row.source} · ${row.result_count}`],
                            ['Status / error', (row) => `${row.status}${row.error_code ? ` · ${row.error_code}` : ''}`],
                            ['Requested', (row) => formatProviderTime(row.created_at)],
                          ]} rows={adminData.searches} />
                          <AdminTable title="Payment verification" emptyText="No payment transactions recorded." columns={[
                            ['Booking', (row) => row.booking_id],
                            ['Provider', (row) => row.provider],
                            ['Provider reference', (row) => row.provider_payment_id || '—'],
                            ['Status', (row) => row.status],
                            ['Amount', (row) => `${row.currency} ${row.amount}`],
                            ['Paid at', (row) => formatProviderTime(row.paid_at)],
                          ]} rows={adminData.payments} />
                          <AdminTable title="Flight tracking updates" emptyText="No provider tracking updates recorded." columns={[
                            ['Flight', (row) => row.provider_flight_id],
                            ['Airline / route', (row) => `${row.airline || row.airline_iata || '—'} · ${row.departure_iata || '—'} → ${row.arrival_iata || '—'}`],
                            ['Provider', (row) => row.provider],
                            ['Date / status', (row) => `${row.flight_date} · ${row.status || 'Unavailable'}`],
                            ['Departure', (row) => `${formatProviderTime(row.scheduled_departure)} · T${row.departure_terminal || '—'} G${row.departure_gate || '—'}`],
                            ['Arrival', (row) => `${formatProviderTime(row.scheduled_arrival)} · T${row.arrival_terminal || '—'} G${row.arrival_gate || '—'} · B${row.baggage_carousel || '—'}`],
                            ['Delay', (row) => `Departure ${row.departure_delay_minutes ?? '—'} min · Arrival ${row.arrival_delay_minutes ?? '—'} min`],
                            ['Captured', (row) => formatProviderTime(row.reported_at)],
                          ]} rows={adminData.tracking} />
                          <AdminTable title="Ticket issuance" emptyText="No tickets have been issued." columns={[
                            ['Booking', (row) => row.booking_id],
                            ['Ticket number', (row) => row.ticket_number || 'Not supplied'],
                            ['Seat', (row) => row.seat_number || 'Not assigned'],
                            ['Issued', (row) => formatProviderTime(row.issued_at)],
                          ]} rows={adminData.tickets} />
                          <AdminTable title="Recent audit events" emptyText="No audit events recorded." columns={[
                            ['Action', (row) => row.action],
                            ['Entity', (row) => `${row.entity_type}${row.entity_id ? ` · ${row.entity_id}` : ''}`],
                            ['Actor', (row) => row.actor_id || 'System'],
                            ['Details', (row) => JSON.stringify(row.details)],
                            ['Time', (row) => formatProviderTime(row.created_at)],
                          ]} rows={adminData.auditLogs} />
                        </div>
                        <p className="admin-safety-note"><ShieldCheck size={15} /> Payment and reservation states are read from protected records. This dashboard does not allow unverified payment reconciliation.</p>
                      </>}
          </section>
        )}

        {page === 'about' && (
          <section className="inner-page content-width about-page"><PageIntro eyebrow="A MORE CONSIDERED WAY TO TRAVEL" title={<>Travel, with a little<br /><span>more thought behind it.</span></>} text="Altitude brings the details of a journey together in a place that feels as considered as the trip itself." />
            <div className="about-image" role="img" aria-label="Airplane wing above the clouds"><span>THE WORLD, A LITTLE CLOSER</span></div>
            <div className="about-bottom"><span className="section-icon"><Sparkles size={19} /></span><div><h3>It starts with clarity.</h3><p>Real flight data, transparent booking details, and useful updates should feel like the foundation of a good journey—not a guessing game.</p></div></div>
          </section>
        )}

        {page === 'contact' && (
          <section className="inner-page content-width contact-page"><PageIntro eyebrow="HERE WHEN YOU NEED US" title={<>Let’s make it<br /><span>a little easier.</span></>} text="Questions about a trip or need a hand? Support details will appear here before booking is available." />
            <div className="contact-grid"><button className="contact-card" onClick={() => setToast('The support inbox is not connected yet. Please check back when booking launches.')}><span className="section-icon"><Headphones size={19} /></span><span><strong>Travel support</strong><small>Support inbox not connected</small></span><ArrowUpRight size={18} /></button><button className="contact-card" onClick={() => user ? navigate('bookings') : setAccountOpen(true)}><span className="section-icon"><Luggage size={19} /></span><span><strong>About your booking</strong><small>Sign in to see your trip details</small></span><ArrowUpRight size={18} /></button></div>
            <p className="contact-note">This is a product preview. Booking support and transactional emails are not available until a booking provider and support inbox are configured.</p>
          </section>
        )}
      </main>

      <Footer onNavigate={navigate} />

      {accountOpen && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAccountOpen(false); }}><section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-heading"><button className="modal-close" aria-label="Close" onClick={() => setAccountOpen(false)}><X size={20} /></button><span className="section-icon"><LockKeyhole size={19} /></span><div className="eyebrow"><span className="eyebrow-line eyebrow-line-blue" />YOUR ALTITUDE ACCOUNT</div><h2 id="auth-heading">{authMode === 'signin' ? 'Welcome back.' : 'Let’s get you started.'}</h2><p className="auth-copy">{authMode === 'signin' ? 'Sign in to pick up where your next journey left off.' : 'Create an account to keep your future travel details together.'}</p><form onSubmit={submitAuth}><label className="field-group"><span>Email address</span><input className="plain-input" type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label><label className="field-group"><span>Password</span><input className="plain-input" type="password" required minLength={8} autoComplete={authMode === 'signin' ? 'current-password' : 'new-password'} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" /></label><button className="button button-navy auth-submit" disabled={authLoading}>{authLoading ? 'Please wait…' : authMode === 'signin' ? 'Sign in' : 'Create account'} <ArrowRight size={16} /></button>{authMessage && <p className="form-message" role="status">{authMessage}</p>}</form><p className="auth-switch">{authMode === 'signin' ? 'New around here?' : 'Already have an account?'} <button onClick={() => { setAuthMode(authMode === 'signin' ? 'signup' : 'signin'); setAuthMessage(''); }}>{authMode === 'signin' ? 'Create an account' : 'Sign in instead'}</button></p><div className="auth-secure"><LockKeyhole size={13} /> Your account is protected by Supabase Authentication.</div></section></div>}
      {toast && <div className="toast-message" role="status"><Check size={16} />{toast}<button aria-label="Dismiss" onClick={() => setToast('')}><X size={15} /></button></div>}
    </div>
  );
}

function AdminStat({ label, value }) {
  return <article className="admin-stat"><span>{label}</span><strong>{value}</strong></article>;
}

function AdminTable({ title, columns, rows, emptyText }) {
  return <section className="admin-table-panel">
    <div className="admin-table-heading"><h2>{title}</h2><span>{rows.length} records</span></div>
    {rows.length === 0 ? <p className="admin-table-empty">{emptyText}</p>
      : <div className="admin-table-scroll"><table><thead><tr>{columns.map(([label]) => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}>{columns.map(([label, render]) => <td key={label}>{render(row)}</td>)}</tr>)}</tbody>
      </table></div>}
  </section>;
}

function airportLabel(airport) {
  return [airport.city, airport.name, airport.iataCode].filter(Boolean).join(' · ');
}

function AirportAutocomplete({ label, value, onChange }) {
  const selectedLabel = airportLabel(value);
  const [query, setQuery] = useState(selectedLabel);
  const [airports, setAirports] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const selectedLabelRef = useRef(selectedLabel);
  const inputId = `${label.toLowerCase()}-airport-input`;
  const listId = `${label.toLowerCase()}-airport-list`;

  useEffect(() => {
    if (!value.iataCode) return;
    selectedLabelRef.current = selectedLabel;
    setQuery(selectedLabel);
  }, [selectedLabel, value.iataCode]);

  useEffect(() => {
    const search = query.trim();
    if (search.length < 3 || search === selectedLabelRef.current) {
      setAirports([]);
      setError('');
      setLoading(false);
      return undefined;
    }

    let active = true;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const result = await searchAirports(search);
        if (active) {
          setAirports(result.airports ?? []);
          setActiveIndex(0);
        }
      } catch (requestError) {
        if (active) {
          setAirports([]);
          setError(requestError instanceof Error ? requestError.message : 'Airport search failed.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  function chooseAirport(airport) {
    const selection = {
      iataCode: airport.iataCode,
      city: airport.city,
      name: airport.name,
      countryCode: airport.countryCode,
    };
    selectedLabelRef.current = airportLabel(selection);
    setQuery(selectedLabelRef.current);
    setAirports([]);
    setOpen(false);
    onChange(selection);
  }

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!open || airports.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % airports.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + airports.length) % airports.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      chooseAirport(airports[activeIndex] ?? airports[0]);
    }
  }

  return <div className="field-group airport-autocomplete">
    <label htmlFor={inputId}>{label}</label>
    <input id={inputId} required autoComplete="off" maxLength={30} role="combobox" aria-autocomplete="list" aria-expanded={open && airports.length > 0} aria-controls={listId} aria-activedescendant={open && airports.length > 0 ? `${listId}-option-${activeIndex}` : undefined} value={query} onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)} onKeyDown={handleKeyDown} onChange={(event) => { setQuery(event.target.value); setAirports([]); setError(''); setActiveIndex(0); setOpen(true); selectedLabelRef.current = ''; onChange({ iataCode: '', city: '', name: '' }); }} placeholder="Search city, airport, or IATA code" />
    {value.iataCode && <small>{value.iataCode} · {value.name}</small>}
    {!value.iataCode && query.trim().length > 0 && query.trim().length < 3 && <small>Type at least 3 characters to search.</small>}
    {loading && <small className="autocomplete-feedback">Searching AirLabs…</small>}
    {error && <small className="autocomplete-error" role="alert">{error}</small>}
    {!loading && !error && open && query.trim().length >= 3 && airports.length === 0 && <small>No airport suggestions found. Try a city name, airport name, or IATA code.</small>}
    {open && airports.length > 0 && <ul id={listId} className="autocomplete-options" role="listbox">{airports.map((airport, index) => <li id={`${listId}-option-${index}`} key={airport.iataCode} role="option" aria-selected={index === activeIndex}><button type="button" onMouseEnter={() => setActiveIndex(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => chooseAirport(airport)}><strong>{airport.city || airport.name} <span>{airport.iataCode}</span></strong><small>{airport.name}{airport.countryCode ? ` · ${airport.countryCode}` : ''}</small></button></li>)}</ul>}
  </div>;
}

function AirlineCodeField({ value, onChange }) {
  const [query, setQuery] = useState(value);
  const [airlines, setAirlines] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const selectedValueRef = useRef(value);

  useEffect(() => {
    const search = query.trim();
    if (search.length < 2 || search === selectedValueRef.current) {
      setAirlines([]);
      setError('');
      return undefined;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const result = await searchAirlines(search);
        if (active) setAirlines(result.airlines ?? []);
      } catch (requestError) {
        if (active) setError(requestError instanceof Error ? requestError.message : 'Airline search failed.');
      } finally {
        if (active) setLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  function chooseAirline(airline) {
    selectedValueRef.current = airline.iataCode;
    setQuery(airline.iataCode);
    setAirlines([]);
    setOpen(false);
    onChange(airline.iataCode);
  }

  return <div className="field-group airline-autocomplete">
    <label htmlFor="airline-code-input">Airline code</label>
    <div className="input-with-icon"><Plane size={17} /><input id="airline-code-input" required autoComplete="off" aria-autocomplete="list" aria-expanded={open && airlines.length > 0} maxLength={3} placeholder="e.g. BA" value={query} onFocus={() => setOpen(true)} onChange={(event) => { const next = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); setQuery(next); setOpen(true); onChange(next); }} /></div>
    {loading && <small className="autocomplete-feedback">Searching AirLabs…</small>}
    {error && <small className="autocomplete-error" role="alert">{error}</small>}
    {open && airlines.length > 0 && <ul className="autocomplete-options airline-options" role="listbox">{airlines.map((airline) => <li key={airline.iataCode} role="option" aria-selected="false"><button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => chooseAirline(airline)}><strong>{airline.iataCode} · {airline.name}</strong><small>{airline.countryCode || 'Airline'}</small></button></li>)}</ul>}
  </div>;
}

function FlightSearchForm({ tripType, setTripType, origin, setOrigin, destination, setDestination, depart, setDepart, returnDate, setReturnDate, passengers, setPassengers, cabin, setCabin, onSubmit, searchMessage, searching }) {
  return <form className="flight-form" onSubmit={onSubmit}>
    <div className="form-topline"><div className="trip-switch" role="group" aria-label="Trip type"><button type="button" className={tripType === 'roundtrip' ? 'selected' : ''} onClick={() => setTripType('roundtrip')}>Round trip</button><button type="button" className={tripType === 'oneway' ? 'selected' : ''} onClick={() => setTripType('oneway')}>One way</button></div><span className="form-topline-note"><ShieldCheck size={14} /> Better trips start with the details</span></div>
    <div className="route-fields"><AirportAutocomplete label="From" value={origin} onChange={setOrigin} /><button type="button" className="swap-airports" aria-label="Swap departure and destination" onClick={() => { setOrigin(destination); setDestination(origin); }}><ArrowDownUp size={16} /></button><AirportAutocomplete label="To" value={destination} onChange={setDestination} /></div>
    <div className="search-fields">
      <label className="field-group"><span>Departure</span><input required type="date" min={dateValue(0)} value={depart} onChange={(event) => { setDepart(event.target.value); if (returnDate < event.target.value) setReturnDate(event.target.value); }} /></label>
      {tripType === 'roundtrip' && <label className="field-group"><span>Return</span><input required type="date" min={depart} value={returnDate} onChange={(event) => setReturnDate(event.target.value)} /></label>}
      <label className="field-group"><span>Passengers</span><select value={passengers} onChange={(event) => setPassengers(event.target.value)}>{[1, 2, 3, 4, 5, 6, 7, 8, 9].map((number) => <option key={number} value={number}>{number} {number === 1 ? 'passenger' : 'passengers'}</option>)}</select></label>
      <label className="field-group"><span>Cabin class</span><select value={cabin} onChange={(event) => setCabin(event.target.value)}>{['Economy', 'Premium Economy', 'Business', 'First Class'].map((option) => <option key={option}>{option}</option>)}</select></label>
    </div>
    <div className="search-submit-row"><span className="secure-caption"><ShieldCheck size={15} /> Duffel sandbox fares · test only</span><button className="button button-blue search-button" disabled={searching}>{searching ? <span className="spinner spinner-light" /> : <Search size={17} />}{searching ? 'Searching test offers' : 'Search test offers'} <ArrowRight size={15} /></button></div>
    {searchMessage && <p className="form-message search-form-message" role="alert">{searchMessage}</p>}
  </form>;
}

function PageIntro({ eyebrow, title, text }) {
  return <div className="page-intro"><div className="eyebrow"><span className="eyebrow-line eyebrow-line-blue" />{eyebrow}</div><h1>{title}</h1><p>{text}</p></div>;
}

function Feature({ icon, number, title, text }) {
  return <article className="feature-card"><div className="feature-card-top"><span className="feature-icon">{icon}</span><span className="feature-number">{number}</span></div><h3>{title}</h3><p>{text}</p></article>;
}

function formatProviderTime(value) {
  if (!value) return 'Unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Unavailable'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function ScheduleCard({ flight }) {
  const airlineLogo = flight.airlineIata
    ? `https://airlabs.co/img/airline/m/${encodeURIComponent(flight.airlineIata)}.png`
    : '';
  return <article className="schedule-card">
    <div className="schedule-card-airline">
      {airlineLogo && <img src={airlineLogo} alt="" onError={(event) => { event.currentTarget.hidden = true; }} />}
      <span><strong>{flight.flightNumber}</strong><small>Airline {flight.airlineIata || 'not supplied'}</small></span>
      {flight.status && <span className="reported-status">{flight.status}</span>}
    </div>
    <div className="schedule-card-route">
      <div><strong>{flight.departureIata}</strong><span>{flight.departureLocalTime || formatProviderTime(flight.departureTime)}</span><small>Departure · airport local time</small></div>
      <div className="schedule-card-line"><span /><Plane size={17} /><span /></div>
      <div><strong>{flight.arrivalIata}</strong><span>{flight.arrivalLocalTime || formatProviderTime(flight.arrivalTime)}</span><small>Arrival · airport local time</small></div>
    </div>
    <div className="schedule-card-footer">
      <span>{flight.durationMinutes != null ? `${flight.durationMinutes} min · provider estimate` : 'Duration unavailable'}</span>
      {flight.departureDelayMinutes != null && <span>Departure delay · {flight.departureDelayMinutes} min</span>}
      {flight.arrivalDelayMinutes != null && <span>Arrival delay · {flight.arrivalDelayMinutes} min</span>}
    </div>
    <p>AirLabs schedule data · informational only · not a bookable fare</p>
  </article>;
}

function DuffelOfferCard({ offer, onSelect, loading }) {
  const price = offer.currency && offer.totalAmount
    ? new Intl.NumberFormat(undefined, { style: 'currency', currency: offer.currency }).format(Number(offer.totalAmount))
    : 'Price unavailable';
  const firstSlice = offer.slices?.[0];
  const baggage = offer.passengers?.[0]?.baggage ?? [];
  const getAirportTime = (value, timeZone) => {
    if (!value) return 'Time unavailable';
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
    if (!match) return 'Time unavailable';
    const [, year, month, day, hour, minute, zone] = match;
    if (zone) {
      const date = new Date(value);
      const options = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
      return timeZone
        ? new Intl.DateTimeFormat(undefined, { ...options, timeZone }).format(date)
        : `${new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(date)} UTC`;
    }
    const monthName = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' })
      .format(new Date(`${year}-${month}-01T12:00:00Z`));
    return `${monthName} ${Number(day)} · ${hour}:${minute}`;
  };
  const formatDuration = (value) => {
    const match = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(value ?? '');
    if (!match) return 'Duration not supplied';
    const hours = Number(match[1] ?? 0);
    const minutes = Number(match[2] ?? 0);
    return [hours ? `${hours}h` : '', minutes ? `${minutes}m` : ''].filter(Boolean).join(' ') || 'Under 1m';
  };
  const fareConditions = [
    ['Changes', offer.conditions?.changeBeforeDeparture],
    ['Refunds', offer.conditions?.refundBeforeDeparture],
  ].filter(([, condition]) => condition);
  return <article className="schedule-card offer-card">
    <div className="schedule-card-airline">
      {offer.airlineLogo && <img src={offer.airlineLogo} alt="" onError={(event) => { event.currentTarget.hidden = true; }} />}
      <span><strong>{offer.airline || 'Airline not supplied'}</strong><small>{offer.airlineCode || 'Duffel test offer'}</small></span>
      <span className="offer-test-badge">TEST OFFER</span>
    </div>
    {(offer.slices ?? []).map((slice, index) => <div className="offer-slice" key={`${offer.id}-${index}`}>
      <strong>{index === 0 ? 'Outbound' : 'Return'}</strong>
      {(slice.segments ?? []).map((segment, segmentIndex) => <div className="offer-segment" key={`${segment.flightNumber || segmentIndex}-${segment.departureTime || ''}`}>
        <div><strong>{segment.origin?.iataCode || '—'}</strong><span>{getAirportTime(segment.departureTime, segment.origin?.timeZone)}</span><small>{segment.origin?.city || segment.origin?.name || 'Origin'}</small></div>
        <div className="schedule-card-line"><span /><Plane size={16} /><span /></div>
        <div><strong>{segment.destination?.iataCode || '—'}</strong><span>{getAirportTime(segment.arrivalTime, segment.destination?.timeZone)}</span><small>{segment.destination?.city || segment.destination?.name || 'Destination'}</small></div>
        <small className="offer-flight-number">{segment.airline || offer.airline || ''} {segment.flightNumber || ''}</small>
      </div>)}
      <small className="offer-stop-count">{Math.max(0, (slice.segments?.length ?? 1) - 1) === 0 ? 'Nonstop' : `${slice.segments.length - 1} stop${slice.segments.length === 2 ? '' : 's'}`}</small>
    </div>)}
    {firstSlice?.duration && <small className="offer-duration">Journey duration · {formatDuration(firstSlice.duration)}</small>}
    <small className="offer-time-note">Times are displayed as returned for each airport; confirm local times before travel.</small>
    {fareConditions.length > 0 && <div className="offer-conditions">{fareConditions.map(([label, condition]) => <span key={label}>{label}: {condition.allowed === true ? 'permitted' : condition.allowed === false ? 'not permitted' : 'rules unavailable'}{condition.amount && condition.currency ? ` · penalty ${condition.currency} ${condition.amount}` : ''}</span>)}</div>}
    <div className="offer-bottom">
      <div><strong>{price}</strong><small>Total price · {offer.currency || 'currency unavailable'}</small></div>
      <span className="offer-baggage">{baggage.length > 0 ? baggage.map((item) => `${item.quantity ?? '—'} ${item.type || 'bag'}`).join(' · ') : 'Baggage not supplied'}</span>
      <button className="button button-navy" type="button" disabled={loading} onClick={() => onSelect(offer)}>
        {loading ? 'Verifying…' : 'Verify and select'} <ArrowRight size={15} />
      </button>
    </div>
    <p>Returned by Duffel sandbox · not valid for real travel · availability and ticketing are not live</p>
  </article>;
}

function TestCheckoutDialog({ offer, userEmail, message, loading, onClose, onSubmit }) {
  const [email, setEmail] = useState(userEmail);
  const [phone, setPhone] = useState('');
  const [passengers, setPassengers] = useState(() => (offer.passengers ?? []).map(() => ({
    firstName: '', lastName: '', dateOfBirth: '', title: 'mr', gender: '',
  })));

  useEffect(() => {
    setEmail(userEmail);
    setPassengers((offer.passengers ?? []).map(() => ({
      firstName: '', lastName: '', dateOfBirth: '', title: 'mr', gender: '',
    })));
  }, [offer.id, userEmail]);

  function updatePassenger(index, field, value) {
    setPassengers((current) => current.map((passenger, passengerIndex) => (
      passengerIndex === index ? { ...passenger, [field]: value } : passenger
    )));
  }

  return <div className="checkout-backdrop" role="presentation">
    <section className="checkout-dialog" role="dialog" aria-modal="true" aria-labelledby="checkout-title">
      <div className="checkout-dialog-heading">
        <div><span className="offer-test-badge">DUFFEL TEST MODE</span><h2 id="checkout-title">Passenger details</h2><p>This sandbox order is for integration testing and cannot be used for travel.</p></div>
        <button className="icon-button" type="button" aria-label="Close passenger details" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="checkout-total"><span>Provider-returned test total</span><strong>{offer.currency} {offer.totalAmount}</strong></div>
      <form className="checkout-form" onSubmit={(event) => { event.preventDefault(); onSubmit({ email, phone, passengers }); }}>
        <label className="field-group"><span>Contact email</span><input required type="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label className="field-group"><span>Contact phone</span><input required type="tel" autoComplete="tel" maxLength={32} value={phone} onChange={(event) => setPhone(event.target.value)} /></label>
        {passengers.map((passenger, index) => <fieldset className="passenger-fields" key={`${offer.id}-${index}`}>
          <legend>Adult passenger {index + 1}</legend>
          <label className="field-group"><span>First name</span><input required autoComplete="given-name" maxLength={100} value={passenger.firstName} onChange={(event) => updatePassenger(index, 'firstName', event.target.value)} /></label>
          <label className="field-group"><span>Last name</span><input required autoComplete="family-name" maxLength={100} value={passenger.lastName} onChange={(event) => updatePassenger(index, 'lastName', event.target.value)} /></label>
          <label className="field-group"><span>Date of birth</span><input required type="date" max={dateValue(0)} value={passenger.dateOfBirth} onChange={(event) => updatePassenger(index, 'dateOfBirth', event.target.value)} /></label>
          <label className="field-group"><span>Title</span><select value={passenger.title} onChange={(event) => updatePassenger(index, 'title', event.target.value)}><option value="mr">Mr</option><option value="mrs">Mrs</option><option value="ms">Ms</option><option value="miss">Miss</option><option value="dr">Dr</option></select></label>
          <label className="field-group"><span>Gender</span><select required value={passenger.gender} onChange={(event) => updatePassenger(index, 'gender', event.target.value)}><option value="">Select gender</option><option value="f">Female</option><option value="m">Male</option></select></label>
        </fieldset>)}
        {message && <p className="form-message" role="alert">{message}</p>}
        <p className="checkout-security-note"><LockKeyhole size={15} /> Card details are entered only on Suby’s hosted sandbox checkout. No card data is collected here.</p>
        <div className="checkout-actions"><button className="button button-outline" type="button" disabled={loading} onClick={onClose}>Back to offers</button><button className="button button-navy" type="submit" disabled={loading}>{loading ? <><span className="spinner spinner-light" /> Preparing checkout</> : <>Continue to test checkout <ArrowRight size={15} /></>}</button></div>
      </form>
    </section>
  </div>;
}

function FlightStatusCard({ flight }) {
  const progress = { scheduled: 0, boarding: 1, departed: 2, active: 3, 'en-route': 3, landed: 4 }[flight.status?.toLowerCase()] ?? -1;
  const stages = ['Scheduled', 'Boarding', 'Departed', 'In flight', 'Landed'];
  const airlineLogo = flight.airlineIata
    ? `https://airlabs.co/img/airline/m/${encodeURIComponent(flight.airlineIata)}.png`
    : '';
  return <article className="flight-status-card"><div className="status-card-heading"><span className="eyebrow"><span className="eyebrow-line eyebrow-line-blue" />REPORTED FLIGHT INFORMATION</span><span className={`reported-status${flight.status?.toLowerCase() === 'landed' ? ' is-landed' : ''}`}>{flight.status || 'Status unavailable'}</span></div>
    <div className="reported-flight-number">{airlineLogo && <img src={airlineLogo} alt="" onError={(event) => { event.currentTarget.hidden = true; }} />}{flight.airline || flight.airlineIata || 'Airline unavailable'} <span>{flight.flightNumber}</span></div>
    <div className="reported-route"><div><span>DEPARTURE</span><strong>{flight.departureAirport || '—'}</strong><small>Scheduled · {formatProviderTime(flight.departureScheduledTime)}</small><small>Estimated · {formatProviderTime(flight.departureEstimatedTime)}</small>{flight.departureActualTime && <small>Actual · {formatProviderTime(flight.departureActualTime)}</small>}{flight.departureDelayMinutes != null && <small>Delay · {flight.departureDelayMinutes} min</small>}<small>Terminal {flight.departureTerminal || '—'} · Gate {flight.departureGate || '—'}</small></div><div className="route-divider"><ArrowRight size={19} /></div><div><span>ARRIVAL</span><strong>{flight.arrivalAirport || '—'}</strong><small>Scheduled · {formatProviderTime(flight.arrivalScheduledTime)}</small><small>Estimated · {formatProviderTime(flight.arrivalEstimatedTime)}</small>{flight.arrivalActualTime && <small>Actual · {formatProviderTime(flight.arrivalActualTime)}</small>}{flight.arrivalDelayMinutes != null && <small>Delay · {flight.arrivalDelayMinutes} min</small>}<small>Terminal {flight.arrivalTerminal || '—'} · Gate {flight.arrivalGate || '—'}</small><small>Baggage · {flight.baggageCarousel || '—'}</small></div></div>
    <div className="progress-track">{stages.map((stage, index) => <div className={`progress-step${progress >= 0 && index <= progress ? ' reached' : ''}`} key={stage}><span className="progress-node">{progress >= 0 && index < progress ? <Check size={11} /> : null}</span><small>{stage}</small></div>)}</div>
    <p className="data-timestamp">Source · {flight.source || 'aviation provider'}{flight.updatedAt ? ` · Last updated ${formatProviderTime(flight.updatedAt)}` : ' · Provider update timestamp unavailable'}. Times are shown in your local timezone. Confirm details with the airline.</p>
  </article>;
}

function Footer({ onNavigate }) {
  return <footer className="site-footer"><div className="footer-main content-width"><div className="footer-brand-col"><a className="brand footer-brand" href="#home" onClick={(event) => { event.preventDefault(); onNavigate('home'); }}><span className="brand-mark"><Plane size={19} /></span><span>altitude<span className="brand-period">.</span></span></a><p>A little more thought behind<br />every journey.</p></div><div className="footer-nav"><span>EXPLORE</span><button onClick={() => onNavigate('book')}>Book flights</button><button onClick={() => onNavigate('status')}>Flight status</button><button onClick={() => onNavigate('bookings')}>My bookings</button></div><div className="footer-nav"><span>ALTITUDE</span><button onClick={() => onNavigate('about')}>About us</button><button onClick={() => onNavigate('contact')}>Contact</button></div><div className="footer-note"><span className="footer-note-icon"><ShieldCheck size={16} /></span><p>We show real flight data when providers are connected. No guessed fares or fabricated confirmations.</p></div></div><div className="footer-bottom content-width"><span>© {new Date().getFullYear()} Altitude Travel. All journeys welcome.</span><span className="footer-bottom-right"><LockKeyhole size={13} /> Made with care, for the journey.</span></div></footer>;
}

export default App;

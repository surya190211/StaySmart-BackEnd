export const INDIA_CONFIG = {
  defaultCountry: 'India',
  defaultCurrency: 'INR',
  currencySymbol: '₹',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  phoneCountryCode: '+91',
  dateFormat: 'DD-MM-YYYY',
};

export const INDIAN_DESTINATIONS = [
  { city: 'Jaipur', state: 'Rajasthan', country: 'India', label: 'Jaipur, Rajasthan, India', lat: 26.9124, lng: 75.7873 },
  { city: 'Udaipur', state: 'Rajasthan', country: 'India', label: 'Udaipur, Rajasthan, India', lat: 24.5854, lng: 73.7125 },
  { city: 'Jodhpur', state: 'Rajasthan', country: 'India', label: 'Jodhpur, Rajasthan, India', lat: 26.2389, lng: 73.0243 },
  { city: 'Delhi', state: 'Delhi NCR', country: 'India', label: 'Delhi, India', lat: 28.6139, lng: 77.2090 },
  { city: 'Mumbai', state: 'Maharashtra', country: 'India', label: 'Mumbai, Maharashtra, India', lat: 19.0760, lng: 72.8777 },
  { city: 'Goa', state: 'Goa', country: 'India', label: 'Goa, India', lat: 15.2993, lng: 74.1240 },
  { city: 'Bengaluru', state: 'Karnataka', country: 'India', label: 'Bengaluru, Karnataka, India', lat: 12.9716, lng: 77.5946 },
  { city: 'Hyderabad', state: 'Telangana', country: 'India', label: 'Hyderabad, Telangana, India', lat: 17.3850, lng: 78.4867 },
  { city: 'Chennai', state: 'Tamil Nadu', country: 'India', label: 'Chennai, Tamil Nadu, India', lat: 13.0827, lng: 80.2707 },
  { city: 'Agra', state: 'Uttar Pradesh', country: 'India', label: 'Agra, Uttar Pradesh, India', lat: 27.1767, lng: 78.0081 },
  { city: 'Varanasi', state: 'Uttar Pradesh', country: 'India', label: 'Varanasi, Uttar Pradesh, India', lat: 25.3176, lng: 82.9739 },
  { city: 'Manali', state: 'Himachal Pradesh', country: 'India', label: 'Manali, Himachal Pradesh, India', lat: 32.2432, lng: 77.1892 },
  { city: 'Shimla', state: 'Himachal Pradesh', country: 'India', label: 'Shimla, Himachal Pradesh, India', lat: 31.1048, lng: 77.1734 },
  { city: 'Kochi', state: 'Kerala', country: 'India', label: 'Kochi, Kerala, India', lat: 9.9312, lng: 76.2673 },
  { city: 'Rishikesh', state: 'Uttarakhand', country: 'India', label: 'Rishikesh, Uttarakhand, India', lat: 30.0869, lng: 78.2676 },
];

export const INTERNATIONAL_DESTINATIONS = [
  { city: 'Lisbon', state: 'Lisbon District', country: 'Portugal', label: 'Lisbon, Portugal', lat: 38.7117, lng: -9.1303 },
  { city: 'Kyoto', state: 'Kyoto Prefecture', country: 'Japan', label: 'Kyoto, Japan', lat: 35.0116, lng: 135.7681 },
  { city: 'Amalfi', state: 'Campania', country: 'Italy', label: 'Amalfi, Italy', lat: 40.6340, lng: 14.6027 },
  { city: 'Zermatt', state: 'Valais', country: 'Switzerland', label: 'Zermatt, Switzerland', lat: 46.0207, lng: 7.7491 },
  { city: 'Oaxaca', state: 'Oaxaca', country: 'Mexico', label: 'Oaxaca, Mexico', lat: 17.0732, lng: -96.7266 },
];

export const ALL_SUPPORTED_DESTINATIONS = [...INDIAN_DESTINATIONS, ...INTERNATIONAL_DESTINATIONS];

export function formatIndianDate(input) {
  if (!input) return '';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

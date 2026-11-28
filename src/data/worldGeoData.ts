export interface CountryGeo {
  code: string;
  isoNumeric: string;
  name: string;
  city: string;
  lon: number;
  lat: number;
}

export interface HomeLocationPreset {
  id: string;
  label: string;
  city: string;
  countryCode: string;
  lon: number;
  lat: number;
}

export const HOME_LOCATIONS: HomeLocationPreset[] = [
  { id: 'us-west', label: 'San Francisco, US', city: 'San Francisco', countryCode: 'US', lon: -122.42, lat: 37.77 },
  { id: 'us-east', label: 'New York, US', city: 'New York', countryCode: 'US', lon: -74.01, lat: 40.71 },
  { id: 'uk-lon', label: 'London, UK', city: 'London', countryCode: 'GB', lon: -0.12, lat: 51.51 },
  { id: 'de-fra', label: 'Frankfurt, DE', city: 'Frankfurt', countryCode: 'DE', lon: 8.68, lat: 50.11 },
  { id: 'jp-tyo', label: 'Tokyo, JP', city: 'Tokyo', countryCode: 'JP', lon: 139.69, lat: 35.68 },
];

export const COUNTRY_COORDS: Record<string, CountryGeo> = {
  US: { code: 'US', isoNumeric: '840', name: 'United States', city: 'Ashburn / San Jose', lon: -96.5, lat: 38.8 },
  CA: { code: 'CA', isoNumeric: '124', name: 'Canada', city: 'Toronto', lon: -79.38, lat: 43.65 },
  MX: { code: 'MX', isoNumeric: '484', name: 'Mexico', city: 'Mexico City', lon: -99.13, lat: 19.43 },
  BR: { code: 'BR', isoNumeric: '076', name: 'Brazil', city: 'São Paulo', lon: -46.63, lat: -23.55 },
  GB: { code: 'GB', isoNumeric: '826', name: 'United Kingdom', city: 'London', lon: -0.12, lat: 51.51 },
  IE: { code: 'IE', isoNumeric: '372', name: 'Ireland', city: 'Dublin', lon: -6.26, lat: 53.35 },
  FR: { code: 'FR', isoNumeric: '250', name: 'France', city: 'Paris', lon: 2.35, lat: 48.86 },
  NL: { code: 'NL', isoNumeric: '528', name: 'Netherlands', city: 'Amsterdam', lon: 4.9, lat: 52.37 },
  DE: { code: 'DE', isoNumeric: '276', name: 'Germany', city: 'Frankfurt', lon: 8.68, lat: 50.11 },
  CH: { code: 'CH', isoNumeric: '756', name: 'Switzerland', city: 'Zurich', lon: 8.54, lat: 47.37 },
  SE: { code: 'SE', isoNumeric: '752', name: 'Sweden', city: 'Stockholm', lon: 18.07, lat: 59.33 },
  FI: { code: 'FI', isoNumeric: '246', name: 'Finland', city: 'Helsinki', lon: 24.94, lat: 60.17 },
  MD: { code: 'MD', isoNumeric: '498', name: 'Moldova', city: 'Chișinău', lon: 28.86, lat: 47.01 },
  BG: { code: 'BG', isoNumeric: '100', name: 'Bulgaria', city: 'Sofia', lon: 23.32, lat: 42.7 },
  RU: { code: 'RU', isoNumeric: '643', name: 'Russia', city: 'Moscow', lon: 37.62, lat: 55.75 },
  TR: { code: 'TR', isoNumeric: '792', name: 'Turkey', city: 'Istanbul', lon: 28.98, lat: 41.01 },
  ZA: { code: 'ZA', isoNumeric: '710', name: 'South Africa', city: 'Johannesburg', lon: 28.04, lat: -26.2 },
  AE: { code: 'AE', isoNumeric: '784', name: 'United Arab Emirates', city: 'Dubai', lon: 55.27, lat: 25.2 },
  IN: { code: 'IN', isoNumeric: '356', name: 'India', city: 'Mumbai', lon: 72.88, lat: 19.08 },
  SG: { code: 'SG', isoNumeric: '702', name: 'Singapore', city: 'Singapore', lon: 103.82, lat: 1.35 },
  CN: { code: 'CN', isoNumeric: '156', name: 'China', city: 'Shenzhen', lon: 114.06, lat: 22.54 },
  KR: { code: 'KR', isoNumeric: '410', name: 'South Korea', city: 'Seoul', lon: 126.98, lat: 37.57 },
  JP: { code: 'JP', isoNumeric: '392', name: 'Japan', city: 'Tokyo', lon: 139.69, lat: 35.68 },
  AU: { code: 'AU', isoNumeric: '036', name: 'Australia', city: 'Sydney', lon: 151.21, lat: -33.87 },
};

/** Reverse lookup from TopoJSON numeric country ID (e.g. "276") to ISO alpha-2 ("DE") */
export const ISO_NUMERIC_TO_ALPHA2: Record<string, string> = Object.values(COUNTRY_COORDS).reduce(
  (acc, c) => {
    acc[c.isoNumeric] = c.code;
    acc[String(Number(c.isoNumeric))] = c.code;
    return acc;
  },
  {} as Record<string, string>
);

export function getCountryGeo(countryCode: string, fallbackName?: string): CountryGeo {
  const key = countryCode.toUpperCase();
  if (COUNTRY_COORDS[key]) return COUNTRY_COORDS[key];
  return {
    code: key || 'UN',
    isoNumeric: '',
    name: fallbackName || 'Unknown',
    city: 'Unknown',
    lon: 12,
    lat: 28,
  };
}

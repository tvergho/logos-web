import axios from 'axios';
import { buildApiUrl } from '../lib/eventScope';

const oldUrl = 'https://logos-web.onrender.com';
const newUrl = 'https://logos-debate.duckdns.org';
const apiUrl = process.env.NODE_ENV === 'development' ? 'http://localhost:5001' : newUrl;

type Params = Record<string, string | number | boolean | undefined | null>;

export const search = async (query: string, cursor = 0, additionalParams: Params = {}) => {
  const url = buildApiUrl(apiUrl, '/query', { search: query, cursor, ...additionalParams });
  const response = await axios.get(url);
  return { results: response.data.results, cursor: response.data.cursor, ld_enabled: response.data.ld_enabled };
};

/** Fetches one card. `params` carries id, occurrence_id, event and the search's filter params. */
export const getCard = async (params: Params & { id: string }) => {
  const response = await axios.get(buildApiUrl(apiUrl, '/card', params));
  return response.data;
};

export const getSchools = async () => {
  const response = await axios.get(`${apiUrl}/schools`);
  return response.data;
};

export const createUser = async (accessToken: string, refreshToken: string) => {
  await axios.post(`${apiUrl}/create-user`, { refresh_token: refreshToken }, { headers: { Authorization: `Bearer ${accessToken}` } });
};

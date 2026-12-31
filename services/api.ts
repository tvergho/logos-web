import axios from 'axios';
import { buildApiUrl, LD_CONTRACT } from '../lib/eventScope';

const oldUrl = 'https://logos-web.onrender.com';
const newUrl = 'https://logos-debate.duckdns.org';
const apiUrl = process.env.NODE_ENV === 'development' ? 'http://localhost:5001' : newUrl;

type Params = Record<string, string | number | boolean | undefined | null>;

export const getEvents = async () => (await axios.get(buildApiUrl(apiUrl, '/events', {}))).data;

const checkEvent = (params: Params) => {
  if (params.event === undefined || params.event === 'policy') return;
  if (params.event !== 'ld' || params.scope_contract !== LD_CONTRACT) throw new Error('Event unavailable');
};

export const search = async (query: string, cursor = 0, additionalParams: Params = {}) => {
  checkEvent(additionalParams);
  const url = buildApiUrl(apiUrl, '/query', { search: query, cursor, ...additionalParams });
  const response = await axios.get(url);
  const {
    results, cursor: next, ld_enabled, scopes, scope_contract,
  } = response.data;
  return {
    results, cursor: next, ld_enabled, scopes, scope_contract,
  };
};

/** Fetches one card. `params` carries id, occurrence_id, event and the search's filter params. */
export const getCard = async (params: Params & { id: string }) => {
  checkEvent(params);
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

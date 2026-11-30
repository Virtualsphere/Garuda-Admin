import apiClient from './apiClient';

const landService = {
  /**
   * Create a new land entry (with farmer details)
   * JWT required — created_by is set from token
   */
  async create(landData) {
    const { data } = await apiClient.post('/land', landData);
    return data;
  },

  /**
   * Get all lands with optional filters
   * @param {Object} [filters] - state, district, mandal, village, verification_status, etc.
   */
  async getAll(filters = {}) {
    const { data } = await apiClient.get('/land', { params: filters });
    return data;
  },

  /**
   * Get land by ID (with all details, farmer, media, etc.)
   */
  async getById(id) {
    const { data } = await apiClient.get(`/land/${id}`);
    return data;
  },

  /**
   * Update land by ID
   */
  async update(id, landData) {
    const { data } = await apiClient.put(`/land/${id}`, landData);
    return data;
  },

  /**
   * Delete land by ID
   */
  async delete(id) {
    const { data } = await apiClient.delete(`/land/${id}`);
    return data;
  },

  /**
   * One node per land for the Land map: pipeline `stage`, acres/value and the
   * best coordinate the backend could resolve (`coord_source` says which).
   *
   * Falls back to the older `/fieldwork/agent/land-nodes` when the server
   * predates `/land/map-nodes` (404). That endpoint has coordinates and
   * boundaries but no verification status and no trainee lands, so its nodes
   * come back with `stage: 'unknown'`.
   */
  async getMapNodes(filters = {}) {
    try {
      const { data } = await apiClient.get('/land/map-nodes', { params: filters });
      return data;
    } catch (err) {
      if (err?.response?.status !== 404) throw err;
      const { data } = await apiClient.get('/fieldwork/agent/land-nodes', { params: filters });
      const rows = data.result || data.data || [];
      return {
        fallback: true,
        data: rows.map((row) => ({ ...row, stage: 'unknown', coord_source: 'land-location' })),
      };
    }
  },

  /**
   * Get lands pending final verification (physical verification already complete)
   */
  async getByVerificationStatus(status) {
    const { data } = await apiClient.get(`/land/pending-final-verification/${status}`);
    return data;
  },

  /**
   * Get lands pending call verification
   */
  async getByCallVerificationStatus(status) {
    const { data } = await apiClient.get(`/land/pending-call-verification/${status}`);
    return data;
  },

  /**
   * Get lands pending physical verification (call verification already complete)
   */
  async getByPhysicalVerificationStatus(status) {
    const { data } = await apiClient.get(`/land/pending-physical-verification/${status}`);
    return data;
  },

  /**
   * Save a land as call-verified. Same body as `update`, but this route is
   * gated by the `call_verification` permission and stamps the verifier.
   */
  async callVerify(id, landData) {
    const { data } = await apiClient.put(`/land/call/verify/${id}`, landData);
    return data;
  },

  /** Lands submitted by employees whose status is TRAINEE. */
  async getTraineeLands() {
    const { data } = await apiClient.get('/trainee/land');
    return data;
  },

  /**
   * Set (or change) the agent officially linked to a land. Passing `null`
   * unlinks it, which is how a land is returned to the unassigned pool.
   */
  async linkToAgent(landId, agentId) {
    const { data } = await apiClient.put(`/land/link-agent/${landId}`, { agentId });
    return data;
  },

  /** Every land officially linked to one agent. */
  async getByAgent(agentId) {
    const { data } = await apiClient.get(`/land/by-agent/${agentId}`);
    return data;
  },
};

export default landService;

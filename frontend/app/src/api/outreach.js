import request from './index.js';

export const getWorkbench = () => request({ url: '/ai/workbench' });
export const getOutreach = id => request({ url: '/ai/outreach/' + encodeURIComponent(id) });
export const setPreference = (id, data) => request({ url: '/ai/outreach/' + encodeURIComponent(id), method: 'patch', data });
export const getAiUsage = () => request({ url: '/ai/usage' });
export const generateCopy = data => request({ url: '/ai/copy', method: 'post', timeout: 15000, data });
export const checkCopy = (id, data) => request({ url: `/ai/copy/${id}/check`, method: 'post', data });
export const markCopy = (id, action, reason) => request({ url: `/ai/copy/${id}/event`, method: 'post', data: { action, ...(reason && {reason}) } });
export const getPending = () => request({url:'/ai/pending'});
export const setPolicy = data => request({url:'/ai/policy', method:'patch', data});

export const getAiSettings = () => request({url:'/ai/settings'});
export const saveAiSettings = data => request({url:'/ai/settings',method:'put',data});
export const testAiSettings = revision => request({url:'/ai/settings/test',method:'post',timeout:12000,data:{revision}});

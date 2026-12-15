import request from './index.js';

export const getSalaryConfig = () => request({ url: '/salaries/config', method: 'get' });
export const updateSalaryConfig = data => request({ url: '/salaries/config', method: 'put', data });
export const getMonthlySalary = month => request({ url: '/salaries/monthly', method: 'get', params: { month } });
export const updateSalaryAttendance = (staffId, data) => request({ url: `/salaries/attendance/${staffId}`, method: 'put', data });

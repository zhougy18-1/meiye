// 依赖待决 Q-05 / Q-06 / Q-07：新字段枚举取自服务端唯一权威配置（p0GapPolicies.js）。
// 陷阱 T-01：createAppointmentSchema 为 additionalProperties:false，必须显式加入三个新字段。
import { P0_GAP_POLICIES } from '../config/p0GapPolicies.js';

const nullableEnum = values => ({ type: ['string', 'null'], enum: [...values, null] });
const appointmentStatusEnum = ['PENDING', 'CONFIRMED', 'ARRIVED', 'IN_SERVICE', 'COMPLETED', 'BILLED', 'EXPIRED', 'CANCELLED', 'NO_SHOW'];

const scheduleProperties = {
  appointmentTime: { type: 'string', format: 'date-time' },
  endTime: { type: 'string', format: 'date-time' },
  assignedStaffId: { type: ['string', 'null'], minLength: 1, maxLength: 191 },
};
export const updateAppointmentScheduleSchema = {
  body: {
    type: 'object', required: ['appointmentTime', 'endTime', 'assignedStaffId', 'expectedSchedule'],
    properties: {
      ...scheduleProperties,
      expectedSchedule: {
        type: 'object', required: ['appointmentTime', 'endTime', 'assignedStaffId', 'status'],
        properties: {
          ...scheduleProperties,
          endTime: { type: ['string', 'null'], format: 'date-time' },
          status: { type: 'string', enum: appointmentStatusEnum },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
};

export const appendAppointmentServicesSchema = {
  body: {
    type: 'object', required: ['serviceIds', 'additionalMinutes', 'expectedAppointment'],
    properties: {
      serviceIds: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 191 } },
      additionalMinutes: { type: 'integer', minimum: 1, maximum: 1440 },
      expectedAppointment: {
        type: 'object', required: ['appointmentTime', 'endTime', 'assignedStaffId', 'status', 'serviceIds'],
        properties: {
          ...scheduleProperties,
          endTime: { type: ['string', 'null'], format: 'date-time' },
          status: { type: 'string', enum: appointmentStatusEnum },
          serviceIds: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 191 } },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
};

export const createAppointmentSchema = {
  body: {
    type: 'object',
    required: ['requestKey', 'customerPhone', 'appointmentTime', 'endTime', 'serviceIds'],
    properties: {
      requestKey: { type: 'string', minLength: 1, maxLength: 128 },
      memberId: { type: ['string', 'null'], maxLength: 191 },
      customerName: { type: ['string', 'null'], maxLength: 50 },
      customerPhone: { type: 'string', minLength: 1, maxLength: 20 },
      appointmentTime: { type: 'string', minLength: 1 },
      endTime: { type: 'string', minLength: 1 },
      assignedStaffId: { type: ['string', 'null'], maxLength: 191 },
      packageHoldingId: { type: ['string', 'null'], maxLength: 191 },
      serviceIds: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 191 },
        minItems: 1,
        maxItems: 20
      },
      notes: { type: ['string', 'null'], maxLength: 500 },
      customerType: nullableEnum(P0_GAP_POLICIES.CUSTOMER_TYPES),
      sourceChannel: nullableEnum(P0_GAP_POLICIES.SOURCE_CHANNELS.map(channel => channel.code)),
      bedId: nullableEnum(P0_GAP_POLICIES.BEDS)
    },
    additionalProperties: false
  }
};

// EP-11：可约容量查询（date 可选，为空时后端回退门店本地今天）。
export const capacityQuerySchema = {
  querystring: {
    type: 'object',
    properties: {
      date: { type: 'string', format: 'date' }
    },
    additionalProperties: false
  }
};

export const updateAppointmentStatusSchema = {
  body: {
    type: 'object',
    required: ['status'],
    properties: {
      status: { type: 'string', enum: appointmentStatusEnum }
    },
    additionalProperties: false
  }
};

export const appointmentsQuerySchema = {
  querystring: {
    type: 'object',
    properties: {
      startDate: { type: 'string', format: 'date' },
      endDate: { type: 'string', format: 'date' },
      staffId: { type: 'string', maxLength: 191 },
      status: { type: 'string', enum: appointmentStatusEnum }
    },
    additionalProperties: false
  }
};

import { phoneSchema, genderEnum, memberStatusEnum, paymentMethodEnum } from './common.js';

export const createMemberSchema = {
  body: {
    type: 'object',
    required: ['name', 'phone'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 50 },
      phone: phoneSchema,
      gender: { type: 'string', enum: genderEnum },
      birthday: { type: ['string', 'null'], format: 'date' },
      smsNotificationEnabled: { type: 'boolean' },
      cardTypeId: { type: 'string', minLength: 1, maxLength: 191 },
      requestKey: { type: 'string', minLength: 1, maxLength: 128 },
      quotedPrice: { type: 'string', pattern: '^\\d{1,8}(\\.\\d{1,2})?$' },
      paymentMethod: { type: 'string', enum: paymentMethodEnum.filter(method => method !== 'MEMBER_CARD') },
      staffId: { type: ['string', 'null'], minLength: 1, maxLength: 191 },
      notes: { type: ['string', 'null'], maxLength: 500 }
    },
    allOf: [{
      if: { required: ['cardTypeId'] },
      then: { required: ['requestKey', 'paymentMethod', 'quotedPrice'] },
      else: { not: { anyOf: [{ required: ['requestKey'] }, { required: ['paymentMethod'] }, { required: ['staffId'] }, { required: ['quotedPrice'] }] } }
    }],
    additionalProperties: false
  }
};

export const updateMemberSchema = {
  body: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 50 },
      phone: phoneSchema,
      gender: { type: 'string', enum: genderEnum },
      birthday: { type: ['string', 'null'], format: 'date' },
      status: { type: 'string', enum: memberStatusEnum },
      smsNotificationEnabled: { type: 'boolean' },
      notes: { type: ['string', 'null'], maxLength: 500 }
    },
    additionalProperties: false
  }
};

export const issueCardSchema = {
  body: {
    type: 'object',
    required: ['cardTypeId'],
    properties: {
      cardTypeId: { type: 'string', minLength: 1, maxLength: 191 },
      expiryDate: { type: ['string', 'null'], format: 'date' }
    },
    additionalProperties: false
  }
};

export const addPendingSchema = {
  body: {
    type: 'object',
    required: ['amount'],
    properties: {
      amount: { type: 'number', exclusiveMinimum: 0, maximum: 999999.99 },
      description: { type: ['string', 'null'], maxLength: 500 },
      createdAt: { type: ['string', 'null'] }
    },
    additionalProperties: false
  }
};

export const clearPendingSchema = {
  body: {
    type: 'object',
    properties: {
      paymentMethod: { type: 'string', enum: ['CASH', 'MEMBER_CARD', 'OTHER'] },
      cardId: { type: ['string', 'null'], maxLength: 191 }
    },
    additionalProperties: false
  }
};

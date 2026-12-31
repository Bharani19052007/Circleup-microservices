import test from 'node:test'
import assert from 'node:assert/strict'
import {activation} from '../producer/activation.js'

test('owner listener can start without activating producer polling',()=>{
    assert.deepEqual(activation({
        NOTIFICATION_OWNER_GRPC_ENABLED:'true',
        NOTIFICATION_PRODUCER_ENABLED:'false'
    }),{listen:true,producer:false})
})

test('legacy producer flag continues to start both listener and polling',()=>{
    assert.deepEqual(activation({
        NOTIFICATION_OWNER_GRPC_ENABLED:'false',
        NOTIFICATION_PRODUCER_ENABLED:'true'
    }),{listen:true,producer:true})
})

test('both components remain disabled unless explicitly enabled',()=>{
    assert.deepEqual(activation({
        NOTIFICATION_OWNER_GRPC_ENABLED:'false',
        NOTIFICATION_PRODUCER_ENABLED:'false'
    }),{listen:false,producer:false})
    assert.deepEqual(activation({}),{listen:false,producer:false})
})

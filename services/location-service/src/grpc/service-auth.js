import { timingSafeEqual } from 'node:crypto'

const directionalKeyNames = [
    'LOCATION_SERVICE_GRPC_KEY',
    'GROUP_TO_LOCATION_GRPC_KEY',
    'AUTH_SERVICE_SECRET'
]

export const isValidServiceKey = (value) =>
    typeof value === 'string' &&
    value.length === 64 &&
    /^[0-9a-fA-F]{64}$/.test(value)

export const validateServiceKey = (value, name) => {
    if (!isValidServiceKey(value)) {
        throw new Error(`${name} must be a 64-character hexadecimal key`)
    }
}

export const verifyServiceKey = (receivedKey, expectedKey) => {
    if (!isValidServiceKey(receivedKey) || !isValidServiceKey(expectedKey)) {
        return false
    }

    return timingSafeEqual(
        Buffer.from(receivedKey, 'hex'),
        Buffer.from(expectedKey, 'hex')
    )
}

export const validateDirectionalServiceKeys = (env) => {
    for (const name of directionalKeyNames) {
        validateServiceKey(env[name], name)
    }

    for (let i = 0; i < directionalKeyNames.length; i++) {
        for (let j = i + 1; j < directionalKeyNames.length; j++) {
            const first = directionalKeyNames[i]
            const second = directionalKeyNames[j]

            if (verifyServiceKey(env[first], env[second])) {
                throw new Error(`${first} and ${second} must be distinct`)
            }
        }
    }
}

export const authenticateService = (call, serviceName, expectedKey) => {
    const names = call.metadata.get('x-service-name')
    const keys = call.metadata.get('x-service-key')

    return names.length === 1 &&
        names[0] === serviceName &&
        keys.length === 1 &&
        verifyServiceKey(keys[0], expectedKey)
}

import grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'
import { fileURLToPath } from 'node:url'

const PROTO_PATH = fileURLToPath(
    new URL('../src/proto/group.proto', import.meta.url)
)

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    defaults: true
})

const groupProto = grpc.loadPackageDefinition(packageDefinition)

const GroupService = groupProto.circleup.group.v1.GroupService

const server = new grpc.Server()

const checkMembership = (call, callback) => {
    const { group_id, user_id } = call.request

    console.log('Membership request received')

    const isMember =
        group_id === 'group-123' &&
        user_id === 'user-123'

    callback(null, {
        is_member: isMember,
        role: isMember ? 'member' : ''
    })
}

server.addService(GroupService.service, {
    checkMembership
})

server.bindAsync(
    '127.0.0.1:50052',
    grpc.ServerCredentials.createInsecure(),
    (error, port) => {
        if (error) {
            console.error(error)
            return
        }

        console.log(`Mock Group Service running on port ${port}`)
    }
)
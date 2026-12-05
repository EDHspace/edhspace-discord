// Discord enum values: chat input = 1, guild install = 0, guild context = 0.
const guildCommand = { type: 1, integration_types: [0], contexts: [0] } as const;

export const commands = [
    {
        ...guildCommand,
        name: "loggame",
        description: "Get a private link to record one result for your pod.",
    },
    {
        ...guildCommand,
        name: "overview",
        description: "View your pod's shared overview and insights without signing in.",
    },
    {
        ...guildCommand,
        name: "pod",
        description: "Manage this server's EDHspace pod connection.",
        default_member_permissions: "32", // MANAGE_GUILD
        options: [
            {
                type: 1,
                name: "connect",
                description: "Pair this server using a code from a pod leader.",
                options: [
                    { type: 3, name: "code", description: "Your pod's pairing code", required: true },
                ],
            },
            {
                type: 1,
                name: "disconnect",
                description: "Disconnect this server from its pod and invalidate unused links.",
            },
        ],
    },
] as const;

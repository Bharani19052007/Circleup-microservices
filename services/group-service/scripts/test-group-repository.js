
import "dotenv/config";

import { createGroup } from "../src/repositories/group.repository.js";

async function testRepository() {

    if (process.env.NODE_ENV !== "development") {
        throw new Error("Development environment required");
    }

    const ownerId = process.env.TEST_USER_ID;

    if (!ownerId) {
        throw new Error("TEST_USER_ID is missing");
    }

    try {

        const group = await createGroup(
            "Repository Test Group",
            "Testing the shared CircleUp database",
            ownerId
        );

        console.log("Group created successfully");
        console.log(group);

    } catch (error) {

        console.error("Group creation failed");
        console.error(error);
        process.exitCode = 1;

    }
}

testRepository();

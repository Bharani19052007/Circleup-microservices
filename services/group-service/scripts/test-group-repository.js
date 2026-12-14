
import "dotenv/config";
import { createGroup } from "../src/repositories/group.repository.js";

if (process.env.NODE_ENV !== "development") {
    throw new Error("Development environment required");
}

try {
    const group = await createGroup(
        "Repository Test Group",
        "Testing the repository layer",
        "11111111-1111-4111-8111-111111111111"
    );

    console.log("Group created successfully");
    console.log(group);

} catch (error) {
    console.error("Group creation failed");
    console.error(error);
    process.exitCode = 1;
}
